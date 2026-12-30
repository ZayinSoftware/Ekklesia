import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  INSTALLATION,
  Installation,
  removeScratch,
  repositoryRoot,
} from "./backup-test-support.js";

/**
 * The page that stands in for the Dashboard while the API is away (ADR 0152 §9), the installer's part: the
 * containers that hold the API's name and address in turn, with Docker stood in for by
 * tests/fixtures/waiting-page/host.sh, which also says who answers at that address after each thing done.
 *
 * What the page itself says: apps/api/tests/waiting-server.test.ts and surfaces/shell/tests/waiting-page.test.ts.
 */

afterAll(removeScratch);

const ADDRESS = "10.249.230.252";
const NAME = "api.ekklesia-main";

const HOST = path.join(repositoryRoot, "tests", "fixtures", "waiting-page", "host.sh");

const run = async (made: Installation, script: string, environment = "") =>
  made.run(`${environment}\nsource ${JSON.stringify(HOST)}\n${script}`);
const seen = (made: Installation) => made.lines("seen");
const left = (made: Installation) => readdir(path.join(made.work, "containers"));
const fails = (made: Installation, what: string) =>
  writeFile(path.join(made.work, `fails-${what}`), "");
const works = (made: Installation, what: string) => rm(path.join(made.work, `fails-${what}`));

/** Every state the installer writes, one a line, at a moment of the examples' own. The page's test reads each. */
const TOLD = path.join(repositoryRoot, "surfaces/shell/tests/fixtures/waiting-states.jsonl");
const MOMENT = "2026-12-30T09:00:00Z";
const says = async (made: Installation) => {
  const text = await readFile(path.join(made.work, "state/waiting/page/state.json"), "utf8");
  const since = /"since":"([^"]+)"/u.exec(text)?.[1];
  return { since, text: since === undefined ? text : text.replace(since, MOMENT) };
};

describe("the page in the API's place (ADR 0152 §9)", () => {
  const AWAY =
    "waiting_page_prepare updating backup 120; module_close_door; compose stop api; waiting_page waiting_page_stand";

  it("answers from the moment the API has stopped until the door opens, and never beside it", async () => {
    const made = await Installation.create();
    const { code, output } = await run(made, `api_runs; ${AWAY}; module_start_api_unseen; opens`);
    expect(code, output).toBe(0);
    // The two moments with nobody are the hand-over's own: the address is let go before it is taken.
    expect(await seen(made)).toEqual([
      "api",
      "nobody",
      "page",
      "nobody",
      "closed",
      "page",
      "closed",
      "api",
    ]);
    expect(await left(made)).toEqual(["api-1"]);
    expect(await made.exists("state/waiting")).toBe(false);
  });

  it("is a container that can do nothing but answer, at the API's name and address", async () => {
    const made = await Installation.create();
    const { code, output } = await run(made, `api_runs; ${AWAY}; module_start_api_unseen`);
    expect(code, output).toBe(0);
    const [own = "", place = ""] = await made.lines("created");
    expect(own).toContain(
      `--network ekklesia-main_ingress --network-alias api --network-alias ${NAME} --ip ${ADDRESS} `,
    );
    expect(place).toContain("--network container:api-1 ");
    for (const created of [own, place]) {
      for (const part of [
        `--label org.ekklesia.install.id=${INSTALLATION}`,
        "--pull never",
        "--read-only --cap-drop ALL --security-opt no-new-privileges:true",
        "--user 1000:1000",
        "target=/run/ekklesia/waiting,readonly",
        "sha256:installed node apps/api/dist/waiting-page.js",
      ]) {
        expect(created).toContain(part);
      }
      // No secret, no setting and no door of the host's.
      expect(created).not.toMatch(/ -e |--env|--publish| -p |docker\.sock|--volume| -v /u);
      expect(created.match(/type=bind/gu)).toHaveLength(1);
    }
  });

  it("has the API's address in every way that an installation is reached", async () => {
    const installer = await readFile(path.join(repositoryRoot, "deploy/ekklesia-install"), "utf8");
    const aliases = [
      ...installer.matchAll(/ {6}ingress:\n(.*\n) {8}aliases:\n {10}- api\.\$\{project\}\n/gu),
    ].map(([, before]) => before?.trim());
    expect(aliases).toEqual(Array(4).fill("ipv4_address: $(api_address)"));
    expect(installer.match(/- api\.\$\{project\}$/gmu)).toHaveLength(aliases.length);
    const { output } = await run(await Installation.create(), "api_address; echo; ingress_address");
    expect(output.trim().split("\n")).toEqual([ADDRESS, "10.249.230.254"]);
  });

  it("has every name that a proxy asks for the API by", async () => {
    const installer = await readFile(path.join(repositoryRoot, "deploy/ekklesia-install"), "utf8");
    // caddyfile_sites <example> <the API's name>: the routes of each proxy, ours and the operator's.
    const asked = [
      ...installer.matchAll(/^ *caddyfile_sites "[^"]+(?:"\)")?" "?([^" ]+)"? /gmu),
    ].map(([, name = ""]) => name.replace("${project}", "ekklesia-main"));
    expect(asked.length).toBeGreaterThan(4);
    const made = await Installation.create();
    await run(made, "api_runs; waiting_page_prepare updating backup 120");
    const [own = ""] = await made.lines("created");
    const names = [...own.matchAll(/--network-alias (\S+)/gu)].map(([, name]) => name);
    expect([...new Set(asked)].sort()).toEqual([...names].sort());
  });

  it("isn't there for an installation that nothing reaches from outside", async () => {
    const made = await Installation.create();
    const { code, output } = await run(
      made,
      `api_runs; ${AWAY}; module_start_api; opens`,
      "PROXY=none",
    );
    expect(code, output).toBe(0);
    expect(output).not.toContain("could not be shown");
    expect(await seen(made)).toEqual(["api", "nobody", "closed", "api"]);
    expect(await made.exists("created")).toBe(false);
  });

  it.each([
    "create",
    "start-page",
    "look",
  ])("stops nothing when Docker's %s fails: the change goes on without it", async (what) => {
    const made = await Installation.create();
    await fails(made, what);
    const { code, output } = await run(
      made,
      `api_runs; waiting_page ${AWAY}; module_start_api_unseen; opens; echo went-on`,
    );
    expect(code, output).toBe(0);
    expect(output).toContain("went-on");
    expect(output).toContain("for the page that stands in for the Dashboard".slice(8));
    expect((await seen(made)).at(-1)).toBe("api");
    expect(await left(made)).toEqual(["api-1"]);
  });

  it("opens no door while it can't be taken away: the API couldn't answer there", async () => {
    const made = await Installation.create();
    const away = await run(
      made,
      `api_runs; ${AWAY}; module_start_api_unseen; : >"$WORK/fails-rm"; opens`,
    );
    expect(away.code).not.toBe(0);
    expect(away.output).toContain("so nobody is answered yet");
    expect(await seen(made)).not.toContain("both");
    expect((await seen(made)).at(-1)).toBe("page");
    // The next run gets there.
    await works(made, "rm");
    expect((await run(made, "opens")).code).toBe(0);
    expect((await seen(made)).at(-1)).toBe("api");
  });

  it("stands again after each point at which a run was cut off", async () => {
    const steps = [
      "waiting_page_prepare updating backup 120",
      "module_close_door; compose stop api",
      "waiting_page waiting_page_stand",
      "module_start_api_unseen",
    ];
    for (let cut = 1; cut <= steps.length; cut += 1) {
      const made = await Installation.create();
      const first = await run(made, `api_runs; ${steps.slice(0, cut).join("; ")}`);
      expect(first.code, first.output).toBe(0);
      // It begins again from the start, as the installer does with what it finds.
      const { code, output } = await run(
        made,
        `module_close_door; compose stop api; waiting_page waiting_page_stand; sees; module_start_api_unseen; opens`,
      );
      expect(code, output).toBe(0);
      expect((await seen(made)).slice(-5), `cut after ${cut}`).toEqual(
        ["page", "nobody", "closed", "page", "closed", "api"].slice(-5),
      );
      expect(await left(made)).toEqual(["api-1"]);
    }
  });

  it("moves to where the API is when that starts again behind the closed door", async () => {
    const made = await Installation.create();
    const { code, output } = await run(
      made,
      `api_runs; ${AWAY}; module_start_api_unseen; waiting_page_follow 0; waiting_page_follow 1; waiting_page_follow 1; waiting_page_follow 2`,
    );
    expect(code, output).toBe(0);
    expect((await made.lines("created")).filter((line) => line.startsWith("restarted"))).toEqual([
      "restarted ekklesia-main-waiting-api",
      "restarted ekklesia-main-waiting-api",
    ]);
  });
});

describe("the page when the new version's API goes for good", () => {
  it("only has to start, and what stood in that one's place goes last", async () => {
    const made = await Installation.create();
    const { code, output } = await run(
      made,
      `api_runs; waiting_page_prepare updating backup 120; module_close_door; compose stop api; waiting_page_stand
module_start_api_unseen; waiting_page_ready; ls "$WORK/containers"; docker rm --force api-1; ls "$WORK/containers"; waiting_page_stand`,
    );
    expect(code, output).toBe(0);
    const own = "ekklesia-main-waiting-own";
    const place = "ekklesia-main-waiting-api";
    expect(output.trim().split("\n")).toEqual(["api-1", place, own, place, own]);
    expect((await seen(made)).slice(-3)).toEqual(["page", "nobody", "page"]);
    expect(await left(made)).toEqual([own]);
  });
});

describe("a page's container", () => {
  it("is this installation's by its id, its instance and its project, and no other is touched", async () => {
    const made = await Installation.create();
    // What an unrelated one, or another instance's, says of itself: `<id> <instance> <project>`.
    const others = {
      "another-installation": `label=org.ekklesia.install.id=another\nlabel=org.ekklesia.install.instance=main\nlabel=org.ekklesia.install.project=ekklesia-main\n`,
      "another-instance": `label=org.ekklesia.install.id=${INSTALLATION}\nlabel=org.ekklesia.install.instance=other\nlabel=org.ekklesia.install.project=ekklesia-other\n`,
      "ekklesia-main-waiting-api": "",
    };
    await run(made, ":");
    for (const [id, labels] of Object.entries(others)) {
      await writeFile(
        path.join(made.work, "containers", id),
        `what=page\nplace=api\nstate=created\nnet=\nrestarts=0\n${labels}`,
      );
    }
    const { code, output } = await run(
      made,
      `api_runs; waiting_page_prepare updating backup 120; module_close_door; compose stop api; waiting_page_stand
module_start_api_unseen; opens`,
    );
    // The page stands under its own name; where another has the name, the change goes on without a page there.
    expect(code, output).toBe(0);
    expect(await made.read("state/logs/module-start.log")).toContain(
      "could not be moved to where the API starts",
    );
    expect((await seen(made)).at(-1)).toBe("api");
    expect(await left(made)).toEqual([
      "another-installation",
      "another-instance",
      "api-1",
      "ekklesia-main-waiting-api",
    ]);
  });
});

describe("what the installer has it say", () => {
  it("is what the page's own test reads, each of them and nothing else", async () => {
    const installer = await readFile(path.join(repositoryRoot, "deploy/ekklesia-install"), "utf8");
    const said = [
      ...installer.matchAll(
        /waiting_page waiting_page_(?:say|prepare) ([a-z]+)(?: ("[^"]*"|[a-z-]+))?/gu,
      ),
    ].map(([, state = "", stage = ""]) => `${state} ${stage.replaceAll('"', "")}`.trim());
    const made = await Installation.create();
    const told: string[] = [];
    for (const [each, seconds] of [
      ...[...new Set(said)].map((state) => [state, "120"]),
      ["updating backup", ""],
    ]) {
      const { code, output } = await run(
        made,
        `api_runs; waiting_page_prepare updating backup ${seconds}; waiting_page_say ${each}`,
      );
      expect(code, output).toBe(0);
      const { since, text } = await says(made);
      if (since !== undefined)
        expect(Math.abs(Date.now() - Date.parse(since))).toBeLessThan(60_000);
      told.push(text);
    }
    expect(told.join("")).toBe(await readFile(TOLD, "utf8"));
  });

  it("is how long a backup and a copy of this database take, and what an update always takes", async () => {
    const made = await Installation.create();
    const seconds = async (kilobytes: string, backup: string) =>
      (
        await run(
          made,
          `volume_room() { ${kilobytes === "" ? "return 1" : `echo "${kilobytes} 999999999"`}; }; move_seconds() { echo ${backup}; }; update_seconds`,
        )
      ).output.trim();
    expect(await seconds("51200", "30")).toBe("121");
    // Fifty gigabytes: about seventeen minutes.
    expect(await seconds(String(50 * 1024 * 1024), "0")).toBe("1114");
    expect(await seconds("", "0")).toBe("90");
  });
});
