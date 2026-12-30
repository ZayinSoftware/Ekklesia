import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  INSTALLATION,
  Installation,
  removeScratch,
  repositoryRoot,
} from "./backup-test-support.js";

/**
 * The installation's own proxy while the platform is updated (ADR 0152 §4, §5): the new release's is tried beside the
 * one that runs, takes its place after the decision, and that one comes back when it doesn't answer as that did. Docker
 * and Compose are stood in for by tests/fixtures/update-proxy/host.sh.
 *
 * The same with real containers: scripts/test-installer.sh.
 */

afterAll(removeScratch);

const HOST = path.join(repositoryRoot, "tests", "fixtures", "update-proxy", "host.sh");
const run = async (made: Installation, script: string, proxy = "caddy") =>
  made.run(`source ${JSON.stringify(HOST)}\nanswers[PROXY]=${proxy}\n${script}`);
const put = async (made: Installation, file: string, content: string) => {
  await mkdir(path.dirname(path.join(made.work, file)), { recursive: true });
  await writeFile(path.join(made.work, file), content);
};
const calls = (made: Installation) => made.lines("calls").catch(() => [] as string[]);
const kept = "state/upgrade-proxy";

const WELL = "ok     the Dashboard\nok     the API's readiness\n";
const AWAY = "failed the Dashboard: it answered 503\nfailed the API's readiness: it answered 503\n";
const BROKEN =
  "failed the Dashboard: the certificate could not be verified\nfailed the API's readiness: the certificate could not be verified\n";
/** Nothing answered: not the same as another one's, whatever that said. */
const DEAD =
  "failed the Dashboard: nothing answers at that address\nfailed the API's readiness: nothing answers at that address\n";

/** What Compose says of the proxy's services: with the whole file's other parts, and what it would make. */
const CONFIG = (work: string) => `name: ekklesia-main
services:
  routing:
    image: sha256:id-of-routing
    volumes:
      - type: bind
        source: ${work}/etc/managed-proxy
        target: /etc/caddy/managed
      - type: bind
        source: ${work}/etc/tls/ca.crt
        target: /etc/caddy/ekklesia-ca.crt
      - type: bind
        source: /etc/machine-id
        target: /run/machine-id
      - type: volume
        source: acme-data
        target: /data
networks:
  ingress:
    name: ekklesia-main_ingress
    ipam:
      config:
        - subnet: 10.249.230.0/24
    internal: true
volumes:
  acme-data:
    name: ekklesia-main_acme-data
    labels:
      org.ekklesia.install.instance: main
x-ekklesia-app:
  env_file:
    - ${work}/etc/env/ekklesia.env
`;

/** An installation with a proxy of its own, of which the trial has already changed the files. */
async function installation(): Promise<Installation> {
  const made = await Installation.create();
  await put(made, "config.yaml", CONFIG(made.work));
  await put(made, "there", "routing\n");
  await put(made, "services", "api\nrouting\npostgres\n");
  await put(made, "runs", "old");
  for (const which of ["old", "new", "tried"]) await put(made, `says-${which}`, WELL);
  for (const [tree, what] of [
    ["etc", "new"],
    ["state/upgrade-copy/etc", "old"],
  ]) {
    await put(made, `${tree}/managed-proxy/Caddyfile`, `${what}\n`);
    await put(made, `${tree}/managed-proxy/published`, "published-at=then\n");
    await put(made, `${tree}/tls/ca.crt`, "the CA\n");
    await put(made, `${tree}/env/ekklesia.env`, "SECRET=1\n");
  }
  return made;
}
const NOTE = 'update_proxy_note "$(update_copy_directory)/proxy.yaml"';
const DECIDED = `${NOTE}; update_proxy_keep; rm -rf "$(update_copy_directory)"; upgrade_journal_set() { :; }; recorded_upgrade() { echo 0.2.16; }`;

describe("the services that people come in through", () => {
  it("are all of those that the installer has beside the platform's own", async () => {
    const installer = await readFile(path.join(repositoryRoot, "deploy/ekklesia-install"), "utf8");
    // In the overlays of a proxy, each service has an image of its own; those it only adds to have none.
    const overlays = [...installer.matchAll(/^ {2}([a-z][a-z-]+):\n {4}image: /gmu)].map(
      ([, name]) => name,
    );
    const { output } = await (await Installation.create()).run(
      'printf "%s\\n" "${UPDATE_PROXY_SERVICES[@]}"',
    );
    const named = output.trim().split("\n");
    expect([...new Set(overlays)].filter((name) => !name?.startsWith("backup")).sort()).toEqual(
      [...named].sort(),
    );
  });

  it("are noted as they run, with nothing of the rest and nothing that Compose would make", async () => {
    const made = await installation();
    const { code, output } = await run(made, NOTE);
    expect(code, output).toBe(0);
    expect(await made.read("overlay")).toBe(
      "services:\n  routing:\n    image: sha256:id-of-routing\n    depends_on: !reset {}\n",
    );
    const noted = (await made.read("state/upgrade-copy/proxy.yaml")) ?? "";
    expect(noted).not.toContain("env_file");
    expect(noted.slice(noted.indexOf("networks:"))).toBe(
      [
        "networks:",
        "  ingress:",
        "    name: ekklesia-main_ingress",
        "    external: true",
        "volumes:",
        "  acme-data:",
        "    name: ekklesia-main_acme-data",
        "    external: true",
        "",
      ].join("\n"),
    );
    expect(await made.exists("state/upgrade-copy/proxy.yaml.overlay")).toBe(false);
  });

  it("aren't noted where there are none, and the update goes on", async () => {
    const made = await installation();
    await put(made, "there", "");
    const { code, output } = await run(made, `${NOTE}; update_proxy_keep`, "existing");
    expect(code, output).toBe(0);
    expect(await made.exists("state/upgrade-copy/proxy.yaml")).toBe(false);
    expect(await made.exists(kept)).toBe(false);
  });

  it("stop the update when what Compose says of them can't be read", async () => {
    const made = await installation();
    await put(made, "config.yaml", "");
    expect((await run(made, `${NOTE} && echo noted || echo no`)).output.trim()).toBe("no");
  });

  it("are kept at the decision with the files that they read, as those were before the trial", async () => {
    const made = await installation();
    const { code, output } = await run(made, `${NOTE}; update_proxy_keep; update_proxy_keep`);
    expect(code, output).toBe(0);
    expect(await made.read(`${kept}/etc/managed-proxy/Caddyfile`)).toBe("old\n");
    expect(await made.read(`${kept}/etc/tls/ca.crt`)).toBe("the CA\n");
    // Nothing that they don't read, least of all a secret.
    expect(await made.exists(`${kept}/etc/env`)).toBe(false);
    // Without its last file it counts for nothing, and is made again.
    await rm(path.join(made.work, kept, "proxy.yaml"));
    await rm(path.join(made.work, kept, "etc/tls/ca.crt"));
    expect((await run(made, "update_proxy_keep; update_proxy_kept && echo kept")).output).toContain(
      "kept",
    );
    expect(await made.exists(`${kept}/etc/tls/ca.crt`)).toBe(true);
  });
});

describe("the new release's proxy, beside the one that runs", () => {
  const TRY = "update_try_proxy";

  it("answers as that one does, and is gone again", async () => {
    const made = await installation();
    await put(made, "says-old", AWAY);
    await put(made, "says-tried", AWAY);
    const { code, output } = await run(made, TRY);
    expect(code, output).toBe(0);
    expect(await calls(made)).toEqual([
      "TRY --detach --no-deps --name ekklesia-main-routing-tried routing",
      "REMOVE tried-one",
    ]);
    expect(await made.read("overlay")).toBe(
      [
        "services:",
        "  routing:",
        '    restart: "no"',
        "    depends_on: !reset {}",
        "    networks:",
        "      ingress:",
        "        ipv4_address: 10.249.230.251",
        "      public: !reset null",
        "    tmpfs:",
        "      - /data/ekklesia",
        "    volumes:",
        "      - acme-data:/data:ro",
        "",
      ].join("\n"),
    );
  });

  it("has a socket and a listener of its own, where people come in through those", async () => {
    const made = await installation();
    const first = await run(made, TRY, "other");
    expect(first.code, first.output).toBe(0);
    expect(await made.read("overlay")).toContain(
      `    volumes:\n      - ${made.work}/release/proxy:/run/ekklesia-routing\n`,
    );
    await put(made, "etc/routing/Caddyfile", "https://a {\n\tbind 10.0.0.62\n\troot * /x\n}\n");
    const second = await run(
      made,
      `routing_origin_address() { printf 10.0.0.62; }
compose() { [[ "$3" != run ]] || { cp "$2" "$WORK/overlay"; cp "$release_work/proxy/Caddyfile" "$WORK/tried-with"; : >"$WORK/tried-runs"; }; }
${TRY}`,
      "tunnel",
    );
    expect(second.code, second.output).toBe(0);
    expect(await made.read("overlay")).toContain("      tunnel-origin: !reset null\n");
    expect(await made.read("tried-with")).toBe(
      "https://a {\n\tbind 10.249.230.251\n\troot * /x\n}\n",
    );
  });

  it.each([
    ["it doesn't answer as that one does", "says-tried", BROKEN],
    ["it says nothing", "says-tried", ""],
    ["it can't be made", "fails-tried", ""],
    // What it would say is what that one says.
    ["it never becomes ready", "fails-tried-start", ""],
    ["the check through it ends before it is done", "exits-tried", "125"],
    ["the check through that one ends before it is done", "exits-running", "125"],
  ])("has the update undone when %s", async (_, file, content) => {
    const made = await installation();
    await put(made, file, content);
    const { code, output } = await run(
      made,
      `update_because() { echo "because $1"; }; release_version=0.2.16; ${TRY}`,
    );
    expect(code).toBe(1);
    expect(output).toContain("because NOT_WELL");
    expect(output).toContain("0.2.16's own proxy does not answer as the one that runs does");
    expect(await made.exists("tried-runs")).toBe(false);
  });

  it.each([
    ["neither says anything", ""],
    ["neither can be asked", DEAD],
    ["both are said half of", "ok     the Dashboard\n"],
  ])("isn't taken for the same when %s", async (_, says) => {
    const made = await installation();
    await put(made, "says-old", says);
    await put(made, "says-tried", says);
    const { code, output } = await run(
      made,
      `update_because() { :; }; release_version=0.2.16; ${TRY}`,
    );
    expect(code).toBe(1);
    expect(output).toContain("0.2.16's own proxy does not answer as the one that runs does");
  });

  it("takes the place of one that an earlier try left, and never of another's with its name", async () => {
    const made = await installation();
    await put(made, "there-already", `${INSTALLATION}|ekklesia-main|main\n`);
    const own = await run(made, TRY);
    expect(own.code, own.output).toBe(0);
    expect((await calls(made))[0]).toBe("REMOVE another-one");
    for (const labels of [
      "||",
      `${INSTALLATION}|ekklesia-other|main`,
      "another|ekklesia-main|main",
    ]) {
      const foreign = await installation();
      await put(foreign, "there-already", `${labels}\n`);
      const { code, output } = await run(foreign, TRY);
      expect(code).toBe(1);
      expect(output).toContain(
        "container another-one, which doesn't say that it is this installation's, has the name ekklesia-main-routing-tried. It was left as it is",
      );
      expect(await calls(foreign)).toEqual([]);
      expect(await foreign.exists("there-already")).toBe(true);
    }
  });

  it("isn't there where the proxy isn't the installation's, or serves nobody yet", async () => {
    for (const proxy of ["none", "existing", "caddy"]) {
      const made = await installation();
      await rm(path.join(made.work, "etc/managed-proxy/published"));
      const { code, output } = await run(made, "update_try_proxy", proxy);
      expect(code, output).toBe(0);
      expect(await calls(made), proxy).toEqual([]);
    }
  });

  it("is got ready before anything stops where it is built here, and nothing says that it runs", async () => {
    const made = await installation();
    const { code, output } = await run(
      made,
      `update_image_names() { :; }; managed_dns() { return 0; }
dns_build_tree() { printf 'tree of %s' "$checkout"; }; dns_image_ours() { return 0; }
dns_image_modules() { dns_build_modules; }; dns_build_modules() { echo dns.providers.cloudflare; }
checkout=/installed; update_images /new; dns_image_tag; echo
[[ ! -e "$(dns_image_record)" ]] && echo "no record"; echo "$checkout"`,
    );
    expect(code, output).toBe(0);
    expect(output).toContain("no record\n/installed\n");
  });
});

describe("the new release's proxy, once the update stays", () => {
  const REPLACE = `${DECIDED}; update_replace_proxy`;
  const WAIT = "--detach --no-deps --timeout 1 --wait --wait-timeout 60";

  it("takes the place of the one before when everybody is answered, and nothing is kept", async () => {
    const made = await installation();
    const { code, output } = await run(made, REPLACE);
    expect(code, output).toBe(0);
    expect((await calls(made)).slice(1)).toEqual(["UP api postgres", `NEW ${WAIT} routing`]);
    expect(await made.exists(kept)).toBe(false);
    expect(await made.read("etc/managed-proxy/Caddyfile")).toBe("new\n");
  });

  it("starts a tunnel's connector last", async () => {
    const made = await installation();
    await put(made, "services", "api\nrouting\ntunnel\ntunnel-gate\ntunnel-guard\npostgres\n");
    const { code, output } = await run(made, REPLACE, "tunnel");
    expect(code, output).toBe(0);
    expect((await calls(made)).slice(1)).toEqual([
      "UP api postgres",
      `NEW ${WAIT} routing tunnel-gate tunnel-guard`,
      "CONNECTOR --timeout 1",
    ]);
  });

  it.each([
    ["doesn't start", "fails-new", ""],
    ["doesn't answer as that one did", "says-new", BROKEN],
    ["says nothing", "says-new", ""],
    ["doesn't answer at all", "says-new", DEAD],
  ])("gives it back when it %s, on the files that one read", async (_, file, content) => {
    const made = await installation();
    await put(made, file, content);
    const { code, output } = await run(made, REPLACE);
    expect(code, output).toBe(0);
    expect(output).toContain("so that one is put back");
    expect((await calls(made)).slice(1)).toEqual([
      "UP api postgres",
      `NEW ${WAIT} routing`,
      `OLD ${WAIT} routing`,
    ]);
    expect(await made.read("runs")).toBe("old");
    expect(await made.read("etc/managed-proxy/Caddyfile")).toBe("old\n");
    expect(await made.exists(`${kept}/old`)).toBe(true);

    // The same update going on later doesn't take it away again.
    const again = await run(made, "update_replace_proxy");
    expect(again.code, again.output).toBe(0);
    expect((await calls(made)).slice(4)).toEqual(["UP api postgres", `OLD ${WAIT} routing`]);
    // The next one notes nothing else, and then tries.
    await rm(path.join(made.work, file));
    if (file !== "fails-new") await put(made, file, WELL);
    await put(made, "etc/managed-proxy/Caddyfile", "newer\n");
    const next = await run(
      made,
      `mkdir -p "$(update_copy_directory)"; ${NOTE}; [[ ! -e "$(update_copy_directory)/proxy.yaml" ]] || exit 9
update_proxy_keep; update_replace_proxy`,
    );
    expect(next.code, next.output).toBe(0);
    expect(await made.exists(kept)).toBe(false);
    expect(await made.read("etc/managed-proxy/Caddyfile")).toBe("newer\n");
  });

  it("gives it back when the tunnel's connector doesn't start, and the next one tries again", async () => {
    const made = await installation();
    await put(made, "services", "api\nrouting\ntunnel\ntunnel-gate\ntunnel-guard\npostgres\n");
    await put(made, "fails-connector", "");
    const { code, output } = await run(made, REPLACE, "tunnel");
    expect(code, output).toBe(0);
    expect(output).toContain("no such image");
    expect(output).toContain("so that one is put back");
    expect((await calls(made)).slice(1)).toEqual([
      "UP api postgres",
      `NEW ${WAIT} routing tunnel-gate tunnel-guard`,
      "CONNECTOR --timeout 1",
      `OLD ${WAIT} routing`,
    ]);
    expect(await made.read("runs")).toBe("old");
    expect(await made.read("etc/managed-proxy/Caddyfile")).toBe("old\n");

    await rm(path.join(made.work, "fails-connector"));
    const next = await run(
      made,
      `mkdir -p "$(update_copy_directory)"; ${NOTE}; update_proxy_keep; recorded_upgrade() { echo 0.2.17; }; update_replace_proxy`,
      "tunnel",
    );
    expect(next.code, next.output).toBe(0);
    expect((await calls(made)).at(-1)).toBe("CONNECTOR --timeout 1");
    expect(await made.read("runs")).toBe("new");
    expect(await made.exists(kept)).toBe(false);
  });

  it("stays when nobody was answered before it either, if it runs", async () => {
    const made = await installation();
    await put(made, "says-old", BROKEN);
    await put(made, "says-new", BROKEN);
    const { code, output } = await run(made, REPLACE);
    expect(code, output).toBe(0);
    expect(await made.exists(kept)).toBe(false);
  });

  it("is compared with what the one before it said, also when the run is cut off in between", async () => {
    const made = await installation();
    await put(made, "says-new", BROKEN);
    // Cut off after the new one had taken its place: this run finds the new one there.
    await run(made, `${DECIDED}; update_new_proxy() { runs new; exit 7; }; update_replace_proxy`);
    expect(await made.read("runs")).toBe("new");
    expect(await made.read(`${kept}/said`)).toBe(WELL);
    const { code, output } = await run(
      made,
      "recorded_upgrade() { echo 0.2.16; }; update_replace_proxy",
    );
    expect(code, output).toBe(0);
    expect(await made.read("runs")).toBe("old");
  });

  it("leaves the update unfinished when neither can be made to run", async () => {
    const made = await installation();
    await put(made, "fails-new", "");
    await put(made, "fails-old", "");
    const { code, output } = await run(made, REPLACE);
    expect(code).toBe(1);
    expect(output).toContain("the proxy that ran before could not be put back");
    expect(await made.exists(`${kept}/proxy.yaml`)).toBe(true);
  });

  it("is replaced by any later install run, which then keeps nothing", async () => {
    const made = await installation();
    await put(made, "says-new", BROKEN);
    await run(made, REPLACE);
    expect(await made.exists(`${kept}/old`)).toBe(true);
    const { code, output } = await run(made, "update_by_trial() { return 1; }; act_services");
    expect(code, output).toBe(0);
    expect((await calls(made)).at(-1)?.trim()).toBe("UP");
    expect(await made.exists(kept)).toBe(false);
  });
});
