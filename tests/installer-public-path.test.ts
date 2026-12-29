import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Installation, INSTALLATION, removeScratch } from "./backup-test-support.js";

/**
 * An installation of a release never becomes one that opens from anywhere until the release that has the
 * checks for it (ADR 0160 §3): not at its first install, whichever proxy or tunnel is named, and not by
 * making a removed tunnel again. One that is public stays so. A development build still can.
 */

afterAll(removeScratch);

const LATER = "an address that opens from anywhere (PRIVATE=no, or PROXY=tunnel) comes in a later";
const NAMES = "files.example.org www.example.org";

/** How it is reached, as an install run settles it before anything is made. */
async function reached(
  given: Record<string, string>,
  options: { composition?: string; network?: string; restore?: string } = {},
): Promise<{ code: number | null; output: string }> {
  const installation = await Installation.create();
  if (options.network !== undefined) {
    await writeFile(path.join(installation.work, "etc/network"), options.network);
  }
  if (options.restore !== undefined) {
    await writeFile(path.join(installation.work, "state/restore"), options.restore);
  }
  return installation.run(
    [
      `composition_kind=${options.composition ?? "release"}`,
      'compose_args=(--project-name ekklesia-main --file "$WORK/compose.yaml")',
      // What each way asks of this server comes after the question of whether it may be public at all.
      "resolve_managed_answers() { :; }; resolve_remote_answers() { :; }; resolve_tunnel_token() { :; }",
      "require_local_docker() { :; }; resolve_routing_group() { :; }",
      'resolve_network_answers && echo "REACHED ${answers[PROXY]} ${answers[PRIVATE]}"',
    ].join("\n"),
    { answers: { HOSTNAME: "www.example.org", STORAGE_HOSTNAME: "files.example.org", ...given } },
  );
}

const PUBLIC = { PRIVATE: "no", PUBLIC_HOSTNAMES: NAMES };
const TUNNEL = {
  CLOUDFLARE_ACCOUNT_ID: "a".repeat(32),
  CLOUDFLARE_ZONE_ID: "b".repeat(32),
  PROXY: "tunnel",
  TUNNEL: "managed",
  ...PUBLIC,
};
const network = (proxy: string, isPrivate: "no" | "yes", more = "") =>
  `proxy=${proxy}\norigins=same\ndashboard-hostname=\nprivate=${isPrivate}\nhostnames=${NAMES}\ningress-subnet=\n${more}`;
const restored = (result: string, names?: string) =>
  `mode=takeover\nrun=1\ninstallation=${INSTALLATION}\ncomputer=church-server\n${
    names === undefined ? "" : `public-names=${names}\n`
  }result=${result}\n`;

describe("a new installation that would open from anywhere (ADR 0160 §3)", () => {
  const ways: [string, Record<string, string>][] = [
    ["the managed proxy", { CERTIFICATES: "http-01", PROXY: "caddy", ...PUBLIC }],
    ["a proxy in a container here", { PROXY: "existing", ...PUBLIC }],
    ["a proxy on this server", { PROXY: "other", ...PUBLIC }],
    [
      "a proxy on another machine",
      {
        PROXY: "other",
        PROXY_CLIENTS: "192.168.1.20",
        PROXY_LISTEN: "192.168.1.10:9443",
        ...PUBLIC,
      },
    ],
    ["a tunnel of its own", TUNNEL],
    ["a tunnel that is there", { PROXY: "tunnel", TUNNEL: "existing", ...PUBLIC }],
    // Before it is told to give PRIVATE=no, which would be refused next.
    ["a tunnel, with nothing said about private", { PROXY: "tunnel" }],
  ];

  it.each(ways)("is refused in a release, through %s", async (_way, given) => {
    const result = await reached(given);
    expect(result.code).toBe(1);
    expect(result.output).toContain(LATER);
    expect(result.output).toContain("Nothing was changed.");
    expect(result.output).not.toContain("REACHED");
  });

  it.each(
    ways.slice(0, -1),
  )("can be tried in a development build, through %s", async (_way, given) => {
    const result = await reached(given, { composition: "development" });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(`REACHED ${given.PROXY} no`);
  });

  it("is refused when nothing says what is being installed", async () => {
    expect((await reached(TUNNEL, { composition: "" })).output).toContain(LATER);
  });

  it.each([
    ["no proxy", {}, "none"],
    ["the managed proxy", { CERTIFICATES: "private-ca", PROXY: "caddy" }, "caddy"],
    ["a proxy on this server", { PROXY: "other" }, "other"],
  ])("leaves a private one as it was, with %s", async (_way, given, proxy) => {
    const result = await reached(given);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(`REACHED ${proxy} yes`);
  });
});

describe("an installation that is there", () => {
  it("stays public when it is, on every later run and upgrade", async () => {
    const tunnel = `tunnel=managed\ncloudflare-account=${"a".repeat(32)}\ncloudflare-zone=${"b".repeat(32)}\n`;
    for (const [proxy, more] of [
      ["caddy", ""],
      ["existing", ""],
      ["other", ""],
      ["tunnel", tunnel],
    ] as const) {
      const result = await reached(
        { PUBLIC_HOSTNAMES: NAMES },
        { network: network(proxy, "no", more) },
      );
      expect(result.code, result.output).toBe(0);
      expect(result.output).toContain(`REACHED ${proxy} no`);
    }
  });

  it("never becomes public when it is private, or has no proxy", async () => {
    for (const [proxy, isPrivate] of [
      ["caddy", "yes"],
      ["none", "yes"],
      ["none", "no"],
    ] as const) {
      const result = await reached(
        { PROXY: "caddy", ...PUBLIC },
        { network: network(proxy, isPrivate) },
      );
      expect(result.code, `${proxy} ${isPrivate}`).toBe(1);
      expect(result.output).toContain("Nothing was changed.");
    }
  });

  it("opens again after a restore, at the address it had and no other", async () => {
    const taken = (names?: string) =>
      reached(TUNNEL, { network: network("none", "yes"), restore: restored("verified", names) });
    const same = await taken(NAMES);
    expect(same.code, same.output).toBe(0);
    expect(same.output).toContain("REACHED tunnel no");
    for (const names of [undefined, "files.other.example www.other.example"]) {
      const result = await taken(names);
      expect(result.code).toBe(1);
      expect(result.output).toContain(LATER);
    }
  });
});

describe("a tunnel that was removed", () => {
  /** tunnel-provision or tunnel-remove, with what it does to the tunnel itself only said. */
  async function tunnel(
    script: string,
    options: { composition?: string; exposure?: string; restored?: boolean } = {},
  ): Promise<{ code: number | null; output: string }> {
    const installation = await Installation.create();
    await mkdir(path.join(installation.work, "etc/tunnel/cloudflare"), { recursive: true });
    await writeFile(
      path.join(installation.work, "etc/composition"),
      `kind=${options.composition ?? "release"}\n`,
    );
    if (options.restored) {
      await writeFile(path.join(installation.work, "etc/tunnel/cloudflare/restored"), "run=1\n");
      await writeFile(path.join(installation.work, "state/restore"), restored("taken-over"));
    }
    return installation.run(
      [
        "tunnel_command_setup() { :; }; refuse_fenced_instance() { :; }",
        "refuse_upgrading_instance() { :; }; refuse_rotating_instance() { :; }",
        "tunnel_journal_valid() { :; }; managed_tunnel() { [[ ${MANAGED:-1} == 1 ]]; }",
        `journal_get() { case "$1" in exposure) echo ${options.exposure ?? "removed"} ;; installation) echo "$install_id" ;; *) echo 1 ;; esac; }`,
        'reprovision_managed_tunnel() { echo "MADE AGAIN"; }',
        script,
      ].join("\n"),
    );
  }

  it("is not made again on an installation of a release", async () => {
    for (const managed of [1, 0]) {
      const result = await tunnel(`MANAGED=${managed}; command_tunnel_provision`);
      expect(result.code).toBe(1);
      expect(result.output).toContain(
        "instance main's tunnel was removed, and an address that opens",
      );
      expect(result.output).toContain("Nothing was changed.");
      expect(result.output).not.toContain("MADE AGAIN");
    }
  });

  it("is told from one that is open, or was closed by a check or a run that was cut off", async () => {
    for (const exposure of ["cleared", "closed", "closing"]) {
      const result = await tunnel("command_tunnel_provision", { exposure });
      expect(result.code, result.output).toBe(0);
      expect(result.output).toContain("MADE AGAIN");
    }
  });

  it("is made again when a takeover brought it here, and in a development build", async () => {
    for (const options of [{ restored: true }, { composition: "development" }]) {
      const result = await tunnel("command_tunnel_provision", options);
      expect(result.code, result.output).toBe(0);
      expect(result.output).toContain("MADE AGAIN");
    }
  });

  it("is not connected by an install run with a token, which names no way that is refused", async () => {
    const install = [
      'mkdir -p "$(tunnel_directory)"; : >"$(tunnel_journal)"',
      "check_connector_token() { :; }",
      "refuse_another_token 0",
    ].join("\n");
    const release = await tunnel(install);
    expect(release.code).toBe(1);
    expect(release.output).toContain(
      "instance main's tunnel was removed, and an address that opens",
    );
    expect(release.output).not.toContain("tunnel-provision");
    for (const options of [{ exposure: "closing" }, { composition: "development" }]) {
      const result = await tunnel(install, options);
      expect(result.code).toBe(1);
      expect(result.output).toContain("reconnect it with ekklesia-install tunnel-provision");
    }
  });

  it("is said to be gone for good before it is removed", async () => {
    const WARNING = "This release never opens it again";
    const remove = [
      "MANAGED=0; exposure=cleared; close_tunnel() { echo CLOSED; }",
      'mkdir -p "$(tunnel_directory)"; : >"$(tunnel_journal)"',
      "write_journal() { :; }; say_cloudflare_untouched() { :; }; fence_present() { return 1; }",
      'confirm_instance() { echo "CONFIRM $1"; }',
      "command_tunnel_remove",
    ].join("\n");
    const release = await tunnel(remove, { exposure: "cleared" });
    expect(release.code, release.output).toBe(0);
    expect(release.output.split("CLOSED").at(0)).toContain(WARNING);
    expect(release.output).not.toContain("tunnel-provision");
    const development = await tunnel(remove, { composition: "development", exposure: "cleared" });
    expect(development.output).not.toContain(WARNING);
    expect(development.output).toContain("ekklesia-install tunnel-provision reconnects it");
  });
});
