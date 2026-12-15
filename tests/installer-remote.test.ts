import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

/**
 * PROXY=other with a proxy on another machine (ADR 0104 §13, as ADR 0114 amends it; slice S3a part 2c),
 * with Docker and the host stubbed: PROXY_LISTEN's and PROXY_CLIENTS' answers and every refusal of
 * ADR 0114 §2, what the installer writes (the routing-remote service, its network, the socket-only
 * overlay unchanged), the comparison of the attended check with the configuration now (the maintainer's
 * decision V1), the installation report's section, and when the listener may open. The listener's
 * configuration and the gate are proved by tests/remote-exposure.test.ts, the whole installer by
 * scripts/test-installer.sh. Doctor's own parser reads exactly the section this asserts
 * (core/tests/remote-proxy-check.test.ts, "reads the installer's own section").
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const installerFile = path.join(repositoryRoot, "deploy", "ekklesia-install");
const execFileAsync = promisify(execFile);
const scratch: string[] = [];

afterAll(async () => {
  await Promise.all(scratch.map((directory) => rm(directory, { recursive: true, force: true })));
});

const INSTALLATION = "0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b";

/** Runs a script with the installer's functions loaded (its final `main "$@"` dropped), in $WORK. */
async function withInstaller(script: string): Promise<{ code: number; output: string }> {
  const work = await mkdtemp(path.join(tmpdir(), "ekklesia-remote-installer-"));
  scratch.push(work);
  const functions = path.join(work, "installer.sh");
  const lines = (await readFile(installerFile, "utf8")).split("\n");
  while (lines.at(-1) === "") lines.pop();
  expect(lines.at(-1)).toBe('main "$@"');
  await writeFile(functions, `${lines.slice(0, -1).join("\n")}\n`);
  try {
    const { stdout, stderr } = await execFileAsync(
      "bash",
      [
        "-c",
        `source ${JSON.stringify(functions)}\nexec {operator_input}</dev/null\nWORK=${JSON.stringify(work)}\n${script}`,
      ],
      { env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } },
    );
    return { code: 0, output: stdout + stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failure.code ?? 1, output: (failure.stdout ?? "") + (failure.stderr ?? "") };
  }
}

// This host, as the stubs show it: a LAN address, a second interface, loopback, Docker's bridge, and one
// public address. Docker's networks: the default bridge and the installation's ingress network.
const HOST = [
  "eth0 192.168.1.10/24 192.168.1.255",
  "eth1 192.168.2.5/24 192.168.2.255",
  "lo 127.0.0.1/8 -",
  "docker0 172.17.0.1/16 172.17.255.255",
  "eth2 198.51.100.5/24 198.51.100.255",
].join("\\n");
const NETWORKS = ["172.17.0.0/16 172.17.0.1", "10.249.221.0/24 -"].join("\\n");

const stubs = (overrides: { security?: string; hosts?: string; networks?: string } = {}) =>
  [
    `docker_security() { printf '%s\\n' ${JSON.stringify(overrides.security ?? "rootless=no userns=no")}; }`,
    `host_ipv4_addresses() { printf '%b\\n' ${JSON.stringify(overrides.hosts ?? HOST)}; }`,
    `docker_ipv4_networks() { printf '%b\\n' ${JSON.stringify(overrides.networks ?? NETWORKS)}; }`,
    "docker_engine_version() { echo 29.9.3; }",
  ].join("\n");

const base = (recorded = "") =>
  [
    `checkout=${JSON.stringify(repositoryRoot)}; scripts_directory="$checkout/deploy/scripts"`,
    `instance=main; project=ekklesia-main; install_id=${INSTALLATION}; source_revision=rev; image_tag=ekklesia-main:development-0f3c2a1b`,
    'etc_root="$WORK/etc"; state_root="$WORK/state"; etc_directory="$etc_root/main"; state_directory="$state_root/main"',
    'mkdir -p "$etc_directory/routing" "$state_directory/steps"',
    // Unprivileged, as CI runs it: ownership is the host's, never what these tests prove.
    "chown() { :; }",
    'ensure_directory() { mkdir -p -- "$3"; }',
    recorded ? `printf '%b\\n' ${JSON.stringify(recorded)} >"$etc_directory/network"` : "",
    "routing_gid=33",
  ].join("\n");

const RECORDED =
  "proxy=other\norigins=same\ndashboard-hostname=\nprivate=yes\nhostnames=ekklesia.example.org storage.example.org\ningress-subnet=10.249.221.0/24\nproxy-group=33\nproxy-ports=\nproxy-listen=192.168.1.10:9443\nproxy-clients=192.168.1.20,192.168.1.21\nremote-subnet=10.249.223.0/24";

// --- Answers (ADR 0114 §2) ----------------------------------------------------------------------------

describe("PROXY_LISTEN's and PROXY_CLIENTS' forms (ADR 0114 §2)", () => {
  const valid = (key: string, value: string) =>
    withInstaller(`valid_answer ${key} ${JSON.stringify(value)} && echo valid`);

  it.each([
    ["PROXY_LISTEN", "192.168.1.10:9443"],
    ["PROXY_LISTEN", "203.0.113.4:443"],
    ["PROXY_CLIENTS", "192.168.1.20"],
    ["PROXY_CLIENTS", "192.168.1.20,203.0.113.9"],
  ])("accepts %s=%s", async (key, value) => {
    expect((await valid(key, value)).output).toBe("valid\n");
  });

  it.each([
    ["[2001:db8::1]:9443", "PROXY_LISTEN's IPv6 form is deferred (ADR 0114)"],
    ["2001:db8::1:9443", "PROXY_LISTEN's IPv6 form is deferred (ADR 0114)"],
    ["0.0.0.0:9443", "never 0.0.0.0"],
    ["192.168.1.10", "PROXY_LISTEN must be one IPv4 address of this host and a port"],
    ["192.168.1.10:0", "PROXY_LISTEN must be one IPv4 address"],
    ["192.168.1.10:65536", "PROXY_LISTEN must be one IPv4 address"],
    ["192.168.01.10:9443", "PROXY_LISTEN must be one IPv4 address"],
    ["ekklesia.example.org:9443", "never a host name"],
  ])("refuses PROXY_LISTEN=%s", async (value, message) => {
    const result = await valid("PROXY_LISTEN", value);
    expect(result.output).toContain(message);
    expect(result.output).not.toContain("valid\n");
  });

  it.each([
    ["2001:db8::7", "PROXY_CLIENTS' IPv6 addresses are deferred (ADR 0114)"],
    ["192.168.1.20,::ffff:192.168.1.21", "PROXY_CLIENTS' IPv6 addresses are deferred (ADR 0114)"],
    ["192.168.1.0/24", "exact addresses, no ranges"],
    ["192.168.1.20 192.168.1.21", "separated by commas"],
    ["192.168.1.20,", "PROXY_CLIENTS must be"],
    ["proxy.example.org", "PROXY_CLIENTS must be"],
    [Array.from({ length: 17 }, (_, i) => `192.168.1.${i + 20}`).join(","), "at most 16"],
  ])("refuses PROXY_CLIENTS=%s", async (value, message) => {
    const result = await valid("PROXY_CLIENTS", value);
    expect(result.output).toContain(message);
    expect(result.output).not.toContain("valid\n");
  });
});

describe("what PROXY_LISTEN and PROXY_CLIENTS may name (ADR 0114 §2), refused before anything is made", () => {
  const resolve = (
    answersScript: string,
    options: Parameters<typeof stubs>[0] = {},
    recorded = "",
  ) =>
    withInstaller(
      [
        base(recorded),
        stubs(options),
        "answers[PROXY]=other; answers[PRIVATE]=yes",
        answersScript,
        'resolve_remote_answers && echo "resolved ${answers[PROXY_LISTEN]:-} ${answers[PROXY_CLIENTS]:-} problem=${remote_problem}"',
      ].join("\n"),
    );
  const listen = "answers[PROXY_LISTEN]=192.168.1.10:9443";

  it("accepts this host's LAN address and other machines' addresses, sorted once each", async () => {
    const result = await resolve(
      `${listen}; answers[PROXY_CLIENTS]=192.168.1.21,192.168.1.20,192.168.1.21`,
    );
    expect(result).toMatchObject({
      code: 0,
      output: "resolved 192.168.1.10:9443 192.168.1.20,192.168.1.21 problem=\n",
    });
  });

  it.each([
    ["127.0.0.1", "PROXY_CLIENTS cannot hold a loopback address (127.0.0.1)"],
    ["0.0.0.0", "PROXY_CLIENTS cannot hold an unspecified address (0.0.0.0)"],
    ["169.254.10.1", "PROXY_CLIENTS cannot hold a link-local address (169.254.10.1)"],
    ["224.0.0.251", "PROXY_CLIENTS cannot hold a multicast address (224.0.0.251)"],
    ["255.255.255.255", "PROXY_CLIENTS cannot hold a broadcast address (255.255.255.255)"],
    ["240.0.0.1", "PROXY_CLIENTS cannot hold a reserved address (240.0.0.1)"],
    ["192.168.1.255", "PROXY_CLIENTS cannot hold a broadcast address (192.168.1.255)"],
    ["192.168.1.10", "PROXY_CLIENTS cannot hold PROXY_LISTEN's own address (192.168.1.10)"],
    ["192.168.2.5", "PROXY_CLIENTS cannot hold one of this host's own addresses (192.168.2.5)"],
    [
      "172.17.0.9",
      "PROXY_CLIENTS cannot hold an address in a Docker network or its gateway (172.17.0.9, in 172.17.0.0/16)",
    ],
    [
      "10.249.221.40",
      "PROXY_CLIENTS cannot hold an address in a Docker network or its gateway (10.249.221.40, in 10.249.221.0/24)",
    ],
  ])("refuses PROXY_CLIENTS holding %s", async (client, message) => {
    const result = await resolve(`${listen}; answers[PROXY_CLIENTS]=192.168.1.20,${client}`);
    expect(result.code).toBe(1);
    expect(result.output).toContain(message);
    expect(result.output).toContain("(ADR 0114 §2). Nothing was changed.");
    expect(result.output).not.toContain("resolved");
  });

  it("refuses a Docker gateway outside its own subnet as well", async () => {
    const result = await resolve(`${listen}; answers[PROXY_CLIENTS]=192.168.3.1`, {
      networks: "10.250.0.0/24 192.168.3.1",
    });
    expect(result.code).toBe(1);
    expect(result.output).toContain("cannot hold an address in a Docker network or its gateway");
  });

  it.each([
    ["127.0.0.1:9443", "PROXY_LISTEN cannot be a loopback address (127.0.0.1)"],
    [
      "192.168.1.99:9443",
      "PROXY_LISTEN's address, 192.168.1.99, is not one of this host's addresses",
    ],
    [
      "172.17.0.1:9443",
      "PROXY_LISTEN's address, 172.17.0.1, is in a Docker network (172.17.0.0/16)",
    ],
    ["198.51.100.5:9443", "PRIVATE=yes, but PROXY_LISTEN's address, 198.51.100.5, is a public one"],
  ])("refuses PROXY_LISTEN=%s", async (value, message) => {
    const result = await resolve(
      `answers[PROXY_LISTEN]=${value}; answers[PROXY_CLIENTS]=192.168.1.20`,
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(message);
  });

  it("accepts a public PROXY_LISTEN with PRIVATE=no", async () => {
    const result = await resolve(
      "answers[PRIVATE]=no; answers[PROXY_LISTEN]=198.51.100.5:9443; answers[PROXY_CLIENTS]=203.0.113.9",
    );
    expect(result.code, result.output).toBe(0);
  });

  it.each([
    [
      "a rootless daemon",
      "rootless=yes userns=no",
      "the Docker daemon is rootless, which relays published connections",
    ],
    ["a daemon remapping user ids", "rootless=no userns=yes", "the Docker daemon remaps user ids"],
  ])("refuses %s", async (_what, security, message) => {
    const result = await resolve(`${listen}; answers[PROXY_CLIENTS]=192.168.1.20`, { security });
    expect(result.code).toBe(1);
    expect(result.output).toContain(`PROXY_LISTEN is refused: ${message}`);
  });

  it("never reads an unreadable host or Docker as having nothing to refuse", async () => {
    for (const [override, message] of [
      ["host_ipv4_addresses() { return 1; }", "this host's IPv4 addresses could not be read"],
      ["docker_ipv4_networks() { return 1; }", "Docker's networks could not be read"],
      ["docker_security() { return 1; }", "Docker's security options could not be read"],
    ] as const) {
      const result = await resolve(`${override}\n${listen}; answers[PROXY_CLIENTS]=192.168.1.20`);
      expect(result.code, override).toBe(1);
      expect(result.output, override).toContain(message);
    }
  });

  it("needs both, or neither", async () => {
    for (const script of [listen, "answers[PROXY_CLIENTS]=192.168.1.20"]) {
      const result = await resolve(script);
      expect(result.code, script).toBe(1);
      expect(result.output).toContain("PROXY_LISTEN and PROXY_CLIENTS go together");
    }
    expect((await resolve("")).output).toBe("resolved   problem=\n");
  });

  it("keeps the recorded answers: omitted ones are the recorded ones, and changed ones are refused", async () => {
    const omitted = await resolve("", {}, RECORDED);
    expect(omitted.output).toBe("resolved 192.168.1.10:9443 192.168.1.20,192.168.1.21 problem=\n");
    const changed = await resolve(`answers[PROXY_CLIENTS]=192.168.1.20`, {}, RECORDED);
    expect(changed.code).toBe(1);
    expect(changed.output).toContain(
      "PROXY_CLIENTS differs from what instance main was installed with (192.168.1.20,192.168.1.21)",
    );
    // The same list in another order is the same answer.
    const reordered = await resolve(
      "answers[PROXY_CLIENTS]=192.168.1.21,192.168.1.20",
      {},
      RECORDED,
    );
    expect(reordered.code, reordered.output).toBe(0);
  });

  it("never refuses a recorded configuration the host has since changed under: it records the problem, which closes the listener", async () => {
    const moved = await resolve("", { hosts: "eth0 192.168.7.10/24 192.168.7.255" }, RECORDED);
    expect(moved.code, moved.output).toBe(0);
    expect(moved.output).toContain(
      "problem=PROXY_LISTEN's address, 192.168.1.10, is not one of this host's addresses",
    );
    const rootless = await resolve("", { security: "rootless=yes userns=no" }, RECORDED);
    expect(rootless.output).toContain("problem=the Docker daemon is rootless");
  });

  it("is only for PROXY=other", async () => {
    const result = await withInstaller(
      [
        base(),
        stubs(),
        "answers[PROXY]=none; answers[HOSTNAME]=ekklesia.example.org; answers[STORAGE_HOSTNAME]=storage.example.org",
        "answers[PROXY_LISTEN]=192.168.1.10:9443",
        "resolve_network_answers && echo resolved",
      ].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain("PROXY_LISTEN is only for PROXY=other (ADR 0104 §13).");
  });
});

// --- What it writes ------------------------------------------------------------------------------------

const setup = (remote: boolean) =>
  [
    base(remote ? RECORDED : (RECORDED.split("\nproxy-listen=")[0] ?? "")),
    "answers[PROXY]=other; answers[ORIGINS]=same; answers[PRIVATE]=yes",
    "answers[HOSTNAME]=ekklesia.example.org; answers[STORAGE_HOSTNAME]=storage.example.org",
    remote
      ? "answers[PROXY_LISTEN]=192.168.1.10:9443; answers[PROXY_CLIENTS]=192.168.1.20,192.168.1.21"
      : "",
    "routing_digest() { echo sha256:routing; }",
    "remote_scripts_digest() { echo sha256:scripts; }",
  ].join("\n");

describe("what a proxy on another machine adds to PROXY=other's overlay (ADR 0104 §13)", () => {
  it("leaves the socket-only overlay exactly as it was", async () => {
    const both = await withInstaller(
      `${setup(true)}\nrouting_content\necho ===\nunset 'answers[PROXY_LISTEN]' 'answers[PROXY_CLIENTS]'\nrouting_content`,
    );
    expect(both.code, both.output).toBe(0);
    const [remoteOutput, withoutOutput] = both.output.split("===\n");
    const without = { output: withoutOutput ?? "" };
    const remote = { output: remoteOutput ?? "" };
    expect(without.output).not.toContain("routing-remote");
    expect(without.output).not.toMatch(/^\s+ports:/mu);
    expect(without.output).toContain(
      "EKKLESIA_CLIENT_ADDRESS_TRUSTED_PROXIES: 10.249.221.254/32\n",
    );
    // Everything the socket-only overlay says, said the same, besides the trusted addresses.
    const strip = (text: string) =>
      text
        .replace(/EKKLESIA_CLIENT_ADDRESS_TRUSTED_PROXIES: .*\n/u, "")
        .replace(/ {2}# A proxy on another machine[\s\S]*?(?=^networks:)/mu, "")
        .replace(/ {2}remote:\n[\s\S]*$/u, "");
    expect(strip(remote.output)).toBe(strip(without.output));
  });

  it("publishes exactly PROXY_LISTEN, from a hardened service whose init is the enforcer, with no client CA key", async () => {
    const result = await withInstaller(`${setup(true)}\nrouting_content`);
    expect(result.code, result.output).toBe(0);
    const overlay = parse(result.output) as {
      services: Record<string, Record<string, unknown>>;
      networks: Record<string, Record<string, unknown>>;
      "x-ekklesia-client-address": Record<string, string>;
    };
    const remote = overlay.services["routing-remote"] ?? {};
    expect(remote.ports).toEqual([
      { target: 9443, published: "9443", host_ip: "192.168.1.10", protocol: "tcp" },
    ]);
    // Nothing else of the installation publishes a port.
    for (const [name, service] of Object.entries(overlay.services)) {
      if (name !== "routing-remote") expect(service.ports, name).toBeUndefined();
    }
    expect(remote).toMatchObject({
      read_only: true,
      cap_drop: ["ALL"],
      cap_add: ["NET_BIND_SERVICE"],
      security_opt: ["no-new-privileges:true"],
      restart: "unless-stopped",
      pids_limit: 128,
    });
    expect(remote.tmpfs).toContain("/run/ekklesia-remote:size=1m,mode=0700");
    expect(remote.entrypoint).toEqual([
      "sh",
      "/opt/ekklesia-remote/lease-enforcer.sh",
      "--gated",
      "/run/ekklesia-remote/lease",
      "200",
      "/opt/ekklesia-remote/remote-guard.sh",
      "caddy",
      "run",
      "--config",
      "/run/ekklesia-remote/active/caddy.json",
    ]);
    // The health check reports only.
    expect((remote.healthcheck as { test: string[] }).test).toEqual([
      "CMD",
      "sh",
      "/opt/ekklesia-remote/remote-guard.sh",
      "--check",
    ]);
    const mounts = JSON.stringify(remote.volumes);
    expect(mounts).not.toMatch(/client-ca|ca\.key|clients\//u);
    for (const target of [
      "/opt/ekklesia-remote",
      "/run/ekklesia-routing/gate",
      "/run/ekklesia-routing/remote",
    ]) {
      expect(mounts).toMatch(new RegExp(`"target":"${target}","read_only":true`, "u"));
    }
    expect(Object.keys(remote.networks as object).sort()).toEqual(["ingress", "remote"]);
    expect(JSON.stringify(remote.networks)).toContain('"ipv4_address":"10.249.221.253"');
    expect(overlay.networks.remote).toEqual({
      labels: { "org.ekklesia.install.id": INSTALLATION, "org.ekklesia.install.instance": "main" },
      ipam: { config: [{ subnet: "10.249.223.0/24" }] },
    });
    // routing-remote names clients to the API, as the routing service does.
    expect(overlay["x-ekklesia-client-address"].EKKLESIA_CLIENT_ADDRESS_TRUSTED_PROXIES).toBe(
      "10.249.221.254/32,10.249.221.253/32",
    );
  });

  it("keeps the compose step's inputs when a certificate is issued or revoked", async () => {
    // Regression: the active pins were among them, so an install run after proxy-client issue redid
    // the compose, data services, services and Doctor steps, and a re-run changed H's step records.
    const result = await withInstaller(
      [
        setup(true),
        'pins="$etc_directory/routing/clients.pins"',
        "inputs_remote | digest_of",
        'printf "edge1 4a %s 2026-12-07T09:00:00Z 2027-12-07T09:00:00Z active\\n" "$(printf "%064d" 0)" >"$pins"',
        "inputs_remote | digest_of",
        'sed -i "s/ active$/ revoked/" "$pins"',
        "inputs_remote | digest_of",
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    const digests = result.output.trim().split("\n");
    expect(digests).toHaveLength(3);
    expect(new Set(digests).size).toBe(1);
  });

  it("records PROXY_LISTEN, PROXY_CLIENTS and the remote subnet only with a proxy on another machine", async () => {
    const result = await withInstaller(
      [
        setup(true),
        "installation_hostnames() { printf '%s\\n' ekklesia.example.org storage.example.org; }",
        "write_if_changed() { printf '%s\\n---\\n' \"$4\"; }",
        "write_network 10.249.221.0/24 '' 10.249.223.0/24",
        "unset 'answers[PROXY_LISTEN]' 'answers[PROXY_CLIENTS]'; write_network 10.249.221.0/24",
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    const [remote, socketOnly] = result.output.split("\n---\n");
    expect(remote).toContain(
      "\nproxy-listen=192.168.1.10:9443\nproxy-clients=192.168.1.20,192.168.1.21\nremote-subnet=10.249.223.0/24",
    );
    expect(socketOnly).not.toContain("proxy-listen");
  });
});

// --- V1: whether the attended check still holds (ADR 0114 §3) ------------------------------------------

describe("the attended check against the configuration now (ADR 0114 §3, decision V1)", () => {
  const RECORD = [
    "verified-at=2026-12-07T09:30:00Z",
    "listen=192.168.1.10:9443",
    "clients=192.168.1.20,192.168.1.21",
    "docker-version=29.9.3",
    "rootless=no",
    "userns=no",
    "listen-interface=eth0",
    "host-addresses=127.0.0.1/8 192.168.1.10/24",
    "docker-networks=172.17.0.0/16>172.17.0.1",
    "binding=192.168.1.10:9443/9443/tcp",
  ].join("\\n");
  const assess = (change = "", record: string | null = RECORD) =>
    withInstaller(
      [
        setup(true),
        stubs(),
        "remote_published_binding() { echo 192.168.1.10:9443/9443/tcp; }",
        record === null ? "" : `printf '%b\\n' ${JSON.stringify(record)} >"$(source_record_file)"`,
        change,
        "remote_assessment",
      ].join("\n"),
    );

  it("holds when nothing changed, and across ordinary restarts (the binding not yet back counts as unchanged)", async () => {
    expect((await assess()).output).toBe("verified -\n");
    expect((await assess("remote_published_binding() { :; }")).output).toBe("verified -\n");
    // Other host addresses, Docker networks or Docker's restarts do not invalidate it by themselves.
    expect(
      (
        await assess(
          `host_ipv4_addresses() { printf '%b\\n' 'eth0 192.168.1.10/24 192.168.1.255\\nwlan0 192.168.5.2/24 -'; }`,
        )
      ).output,
    ).toBe("verified -\n");
  });

  it("is unverified without a record, or with one for another listener or client list", async () => {
    expect((await assess("", null)).output).toBe("unverified never-checked\n");
    expect(
      (
        await assess(
          "",
          RECORD.replace("clients=192.168.1.20,192.168.1.21", "clients=192.168.1.20"),
        )
      ).output,
    ).toBe("unverified other-configuration\n");
  });

  it("stays open but is due again when only Docker's version changed: never counted as verified", async () => {
    expect((await assess("docker_engine_version() { echo 30.0.1; }")).output).toBe(
      "revalidate docker\n",
    );
  });

  it.each([
    [
      "a rootless daemon",
      "docker_security() { echo 'rootless=yes userns=no'; }",
      "invalidated address-or-daemon",
    ],
    [
      "PROXY_LISTEN's address on another interface",
      `host_ipv4_addresses() { printf '%b\\n' 'br0 192.168.1.10/24 192.168.1.255'; }`,
      "invalidated listen-interface",
    ],
    [
      "another published binding",
      "remote_published_binding() { echo '0.0.0.0:9443/9443/tcp'; }",
      "invalidated binding",
    ],
    [
      "a client now inside a Docker network",
      "remote_problem='PROXY_CLIENTS cannot hold an address in a Docker network'",
      "invalidated address-or-daemon",
    ],
  ])("is invalidated by %s", async (_what, change, expected) => {
    // resolve_remote_answers sets remote_problem from the same stubs before every comparison.
    const result = await assess(
      `${change}\nremote_problem="\${remote_problem:-$(remote_daemon_problem "$(docker_security)")}"`,
    );
    expect(result.output).toBe(`${expected}\n`);
  });

  it("is unknown, never verified, when the configuration cannot be read", async () => {
    expect((await assess("docker_engine_version() { return 1; }")).output).toBe("unknown -\n");
    expect((await assess("host_ipv4_addresses() { return 1; }")).output).toBe("unknown -\n");
    // Regression (review of 8a732ab): an unreadable binding was read as the word `unreadable`.
    expect((await assess("remote_published_binding() { return 1; }")).output).toBe("unknown -\n");
  });

  it("never holds for a record without exactly the published binding, even while routing-remote is down", async () => {
    // Regression (review of 8a732ab): a record holding `unreadable` matched an unreadable binding now.
    for (const recorded of ["unreadable", "none", "0.0.0.0:9443/9443/tcp"]) {
      const record = RECORD.replace("binding=192.168.1.10:9443/9443/tcp", `binding=${recorded}`);
      expect((await assess("", record)).output, recorded).toBe("invalidated binding\n");
      expect((await assess("remote_published_binding() { :; }", record)).output, recorded).toBe(
        "invalidated binding\n",
      );
    }
  });
});

describe("verify-source records only the configuration its probes ran against (ADR 0114 §3)", () => {
  // The listener, Docker and the operator stood in for (the gate and the real commands are
  // tests/remote-exposure.test.ts's and the installer suite's): every probe sees edge1's and the
  // verification certificate, and the operator answers yes. $WORK/confirming exists from the first
  // confirmation on, after the probes.
  const verify = (change = "") =>
    withInstaller(
      [
        setup(true),
        stubs(),
        "remote_published_binding() { echo 192.168.1.10:9443/9443/tcp; }",
        "remote_command_setup() { :; }",
        "regenerate_remote_close() { :; }",
        "issue_pinned() { issued_serial=5a; }",
        "write_remote_source() { :; }",
        `source_digest() { echo "sha256:$(printf '%064d' 0)"; }`,
        "wait_remote_open() { :; }",
        "remote_host_refused() { :; }",
        "remote_service_id() { echo routing-remote; }",
        "docker() { :; }",
        `remote_check() { cat >/dev/null; [[ "$1" == seen ]] && printf '192.168.1.20 4a edge1\\n192.168.1.20 5a verify\\n'; }`,
        `pin_lines() { [[ " $* " != *" active "* ]] || echo "edge1 4a fp 2026-12-07T09:00:00Z 2027-12-07T09:00:00Z active"; }`,
        "lapse_pins() { :; }",
        "remote_record_assessment() { :; }",
        `verification_read() { [[ "$1" != Is* ]] || touch "$WORK/confirming"; printf -v "$2" yes; }`,
        change,
        '(command_proxy_client_verify_source) 2>&1 | grep "^ekklesia-install: " || true',
        'echo "gate=$(cat "$(remote_gate_file)")"',
        'if [[ -f "$(source_record_file)" ]]; then echo "recorded $(marker_get "$(source_record_file)" listen-interface) $(marker_get "$(source_record_file)" binding)"; else echo "nothing recorded"; fi',
      ].join("\n"),
    );

  it("records the configuration the probes ran against when nothing changed", async () => {
    const result = await verify();
    expect(result.output).toBe("gate=closed\nrecorded eth0 192.168.1.10:9443/9443/tcp\n");
  });

  it.each([
    [
      "PROXY_LISTEN's address moving to another interface between the probes and the confirmation",
      `host_ipv4_addresses() { if [[ -e "$WORK/confirming" ]]; then printf '%b\\n' 'br0 192.168.1.10/24 192.168.1.255'; else printf '%b\\n' 'eth0 192.168.1.10/24 192.168.1.255'; fi; }`,
      "changed during the verification",
    ],
    [
      "the published binding changing between the probes and the confirmation",
      `remote_published_binding() { if [[ -e "$WORK/confirming" ]]; then echo 0.0.0.0:9443/9443/tcp; else echo 192.168.1.10:9443/9443/tcp; fi; }`,
      "no longer published on exactly 192.168.1.10:9443",
    ],
    [
      "Docker's version changing between the probes and the confirmation",
      `docker_engine_version() { if [[ -e "$WORK/confirming" ]]; then echo 30.0.1; else echo 29.9.3; fi; }`,
      "changed during the verification",
    ],
    [
      "the binding unreadable before the probes",
      "remote_published_binding() { return 1; }",
      "could not be read, or the listener is not published on exactly 192.168.1.10:9443",
    ],
    [
      "the binding unreadable at the confirmation",
      `remote_published_binding() { [[ ! -e "$WORK/confirming" ]] || return 1; echo 192.168.1.10:9443/9443/tcp; }`,
      "could not be read, or the listener is no longer published",
    ],
    [
      "PROXY_LISTEN's interface not found",
      `host_ipv4_addresses() { printf '%b\\n' 'eth0 192.168.7.10/24 192.168.7.255'; }`,
      "could not be read, or the listener is not published",
    ],
  ])("records nothing, and leaves the listener closed, for %s", async (_what, change, why) => {
    // Regression (review of 8a732ab): the record was read only after the confirmation, with nothing
    // compared, so it could name a configuration no probe ran against.
    const result = await verify(change);
    expect(result.output).toContain(why);
    expect(result.output).toContain("Nothing was recorded; the listener is closed");
    expect(result.output).toMatch(/gate=closed\nnothing recorded\n$/u);
  });
});

describe("when the listener may open, and what the report says (ADR 0104 §13; ADR 0114 §3)", () => {
  const decide = (prepare: string) =>
    withInstaller(
      [
        setup(true),
        stubs(),
        "remote_published_binding() { echo 192.168.1.10:9443/9443/tcp; }",
        'remote_assessment() { echo "${ASSESSMENT:-verified -}"; }',
        'pin_lines() { [[ "${1:-}" != active || -n "${NO_PINS:-}" ]] || echo "edge1 4a fp 2026-12-07T09:00:00Z 2027-12-07T09:00:00Z active"; }',
        prepare,
        'remote_decide; echo "decision=${remote_decision} reason=${remote_reason}"',
      ].join("\n"),
    );

  it("opens only with a check that holds, no hold, a certificate, and the publish step reached", async () => {
    expect((await decide("current_step=publish")).output).toBe("decision=open reason=\n");
    expect((await decide("mark_step publish x")).output).toBe("decision=open reason=\n");
    expect((await decide("current_step=publish; ASSESSMENT='revalidate docker'")).output).toBe(
      "decision=open reason=\n",
    );
    const cases: [string, string][] = [
      ["", "nothing is published before the install run's publish step"],
      [
        "current_step=publish; ASSESSMENT='unverified never-checked'",
        "remote client address: unverified; the listener stays closed",
      ],
      ["current_step=publish; ASSESSMENT='unknown -'", "could not be compared"],
      ["current_step=publish; NO_PINS=1", "no proxy has a certificate yet"],
      ["current_step=publish; set_remote_hold revocation", "a revocation is unfinished"],
      ["current_step=publish; set_remote_hold restore restored", "the installation was restored"],
      [
        "current_step=publish; set_remote_hold enforcement host-not-refused",
        "an enforcement failure was detected (host-not-refused)",
      ],
    ];
    for (const [prepare, reason] of cases) {
      const result = await decide(prepare);
      expect(result.output, prepare).toContain("decision=closed reason=");
      expect(result.output, prepare).toContain(reason);
    }
  });

  it("closes a listener found open without a check that holds before saying anything about it", async () => {
    const result = await withInstaller(
      [
        setup(true),
        stubs(),
        'write_remote_gate "open sha256:$(printf "%064d" 0)"',
        'remote_assessment() { echo "unverified never-checked"; }',
        "remote_record_assessment",
        'echo "gate=$(remote_gate_state)"',
        'cat "$(remote_assessment_file)"',
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("gate=closed");
    expect(result.output).toContain(
      "state=unverified\nreason=never-checked\nlistener=closed\nhold=\n",
    );
  });

  it("writes exactly the section Core reads, with no address, version or certificate in it", async () => {
    const result = await withInstaller(
      [
        setup(true),
        stubs(),
        'printf "verified-at=2026-12-07T09:30:00Z\\nlisten=192.168.1.10:9443\\n" >"$(source_record_file)"',
        'write_remote_gate "open sha256:$(printf "%064d" 0)"',
        'remote_assessment() { echo "revalidate docker"; }',
        'mkdir -p "$(report_directory)"',
        'printf \'%s\' \'{"format":"ekklesia-installation-report","version":1}\' >"$(report_directory)/$REPORT_NAME"',
        "remote_record_assessment",
        'cat "$(report_directory)/$REPORT_NAME"; echo',
        // Refreshed again: one section, never two.
        'remote_assessment() { echo "invalidated binding"; }',
        "close_remote invalidated binding",
        "remote_record_assessment",
        'cat "$(report_directory)/$REPORT_NAME"',
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    const [first, second] = result.output.split("\n").filter((line) => line !== "");
    for (const line of [first, second]) {
      expect(line).not.toMatch(/192\.168|29\.9|sha256|edge1/u);
    }
    // Exactly the shape core/tests/remote-proxy-check.test.ts reads with Doctor's parser: every key, and
    // nothing else, beside the report's own.
    const checkedAt = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u);
    expect(JSON.parse(first ?? "")).toEqual({
      format: "ekklesia-installation-report",
      version: 1,
      remoteProxy: {
        verification: "revalidate",
        listener: "open",
        hold: null,
        checkedAt,
        verifiedAt: "2026-12-07T09:30:00Z",
      },
    });
    expect(JSON.parse(second ?? "")).toEqual({
      format: "ekklesia-installation-report",
      version: 1,
      remoteProxy: {
        verification: "invalidated",
        listener: "closed",
        hold: "invalidated",
        checkedAt,
        verifiedAt: "2026-12-07T09:30:00Z",
      },
    });
    expect(second?.match(/remoteProxy/gu)).toHaveLength(1);
  });
});

describe("revocation's refused connection (ADR 0104 §13, 'Revocation' step 4)", () => {
  it("keeps the --check-key copy through the verification container's start, and removes a leftover one", async () => {
    // Regression: the copy was in the check directory, which starting the verification container
    // removes, so the refused connection was never made and revoke --check-key always failed.
    const result = await withInstaller(
      [
        setup(true),
        "docker() { :; }",
        "write_remote_source() { :; }",
        'mkdir -p "$(remote_check_directory)"',
        'echo key >"$(revoked_key_copy_file)"',
        "start_remote_check active probe",
        'test -f "$(revoked_key_copy_file)" && echo kept',
        "lapse_pins() { :; }",
        "remote_cleanup >/dev/null",
        'test ! -e "$(revoked_key_copy_file)" && echo removed',
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toBe("kept\nremoved\n");
    const code = await readFile(installerFile, "utf8");
    expect(code).toContain('key_copy="$(revoked_key_copy_file)"');
  });
});

describe("closing first, and never a bypass (ADR 0104 §13; ADR 0114 §3)", () => {
  it("closes the listener first in discard, before anything is removed", async () => {
    const code = await readFile(installerFile, "utf8");
    const discard = code.slice(code.indexOf("command_discard() {"));
    expect(discard.indexOf("close_remote")).toBeGreaterThan(0);
    expect(discard.indexOf("close_remote")).toBeLessThan(
      discard.indexOf("discard_remove_resources"),
    );
  });

  it("opens only through open_remote, which only remote_decide's `open` reaches, and records a check only in verify-source", async () => {
    const code = await readFile(installerFile, "utf8");
    // The gate record is written `open` in one place, and the attended check's record in one.
    expect([...code.matchAll(/write_remote_gate "open /gu)]).toHaveLength(1);
    expect(code.indexOf('write_remote_gate "open ')).toBeGreaterThan(
      code.indexOf("open_remote() {"),
    );
    expect([...code.matchAll(/"\$\(source_record_file\)" 600/gu)]).toHaveLength(1);
    const verify = code.slice(
      code.indexOf("command_proxy_client_verify_source() {"),
      code.indexOf("verification_read() {"),
    );
    expect(verify).toContain('write_if_changed "$(source_record_file)" 600 root:root "$record"');
    for (const call of [...code.matchAll(/^\s+open_remote$/gmu)]) {
      const before = code.slice(Math.max(0, (call.index ?? 0) - 400), call.index);
      expect(before).toMatch(/remote_decision" == open/u);
    }
    // No answer, option or environment variable skips the check.
    expect(code).not.toMatch(/SKIP_VERIFY|NO_VERIFY|--skip-verif|--force-open|REMOTE_UNVERIFIED/iu);
  });
});

describe("rotate: the client CA replaced, and every proxy paired again (ADR 0102 §15; S12-4b)", () => {
  it("closes the listener, revokes every certificate the old CA issued, deletes the keys made here, and puts the staged CA in place", async () => {
    const result = await withInstaller(`${base(RECORDED)}
      mkdir -p "$state_directory/logs"
      remote_listening() { :; }
      ensure_directory 700 root:root "$(client_ca_directory)"
      sh "$scripts_directory/client-certificate.sh" ca "$(client_ca_directory)" main
      cp "$(client_ca_directory)/ca.crt" "$WORK/old-ca.crt"
      # Two proxies, one key made here; a verification certificate left by an interrupted check.
      issue_pinned edge1 600 - active >/dev/null
      openssl ecparam -name prime256v1 -genkey -noout -out "$WORK/edge2.key" 2>/dev/null
      openssl req -new -key "$WORK/edge2.key" -subj /CN=edge2 -out "$WORK/edge2.csr" 2>/dev/null
      issue_pinned edge2 600 "$WORK/edge2.csr" active >/dev/null
      issue_pinned verify 60 - verify >/dev/null
      # The listener's configuration, open, with the active pins.
      mkdir -p "$(remote_source_directory)/pins"
      cp "$(client_ca_directory)/ca.crt" "$(remote_source_directory)/client-ca.crt"
      printf '{}\\n' >"$(remote_source_directory)/caddy.json"
      while read -r name serial _; do cp "$(pin_certificate "$name" "$serial")" "$(remote_source_directory)/pins/$(pin_file_name "$name" "$serial")"; done < <(pin_lines active)
      write_remote_gate "open sha256:$(printf '%064d' 0)"
      # The staged set's client CA, and the journal that commits it.
      mkdir -p "$etc_directory/rotate/trust/client"
      sh "$scripts_directory/client-certificate.sh" ca "$etc_directory/rotate/trust/client" main
      printf 'started=2026-12-14T17:00:00Z\\nstaged=sha256:x\\n' >"$state_directory/rotate"
      rotate_client_ca
      echo "gate=$(remote_gate_state)"
      echo "states=$(pin_lines | awk '{ print $1 "=" $6 }' | paste -sd ' ' -)"
      { ls "$(clients_directory)"/*/*.key 2>/dev/null || true; } | wc -l | sed 's/^/keys-here=/'
      cmp -s "$(client_ca_directory)/ca.crt" "$etc_directory/rotate/trust/client/ca.crt" && cmp -s "$(client_ca_directory)/ca.key" "$etc_directory/rotate/trust/client/ca.key" && echo staged-ca
      cmp -s "$(routing_directory)/client-ca.archive/20261214T170000Z/ca.crt" "$WORK/old-ca.crt" && echo old-archived
      cmp -s "$(remote_source_directory)/client-ca.crt" "$(client_ca_directory)/ca.crt" && echo source-ca-current
      ls -A "$(remote_source_directory)/pins" | wc -l | sed 's/^/source-pins=/'
      # A proxy's old certificate does not chain to the new CA.
      openssl verify -CAfile "$(client_ca_directory)/ca.crt" "$(pin_certificate edge2 "$(pin_lines | awk '$1 == "edge2" { print $2 }')")" >/dev/null 2>&1 || echo edge2-refused
      # Run again: nothing more changes.
      before="$(cat "$(pins_file)")"
      rotate_client_ca >/dev/null
      [[ "$(cat "$(pins_file)")" == "$before" ]] && cmp -s "$(client_ca_directory)/ca.crt" "$etc_directory/rotate/trust/client/ca.crt" && echo again-unchanged`);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      "The listener for proxies on other machines is closed, every certificate its client CA issued is revoked, and a new client CA takes its place.",
    );
    expect(result.output).toContain(
      [
        "gate=closed",
        "states=edge1=revoked edge2=revoked verify=revoked",
        "keys-here=0",
        "staged-ca",
        "old-archived",
        "source-ca-current",
        "source-pins=0",
        "edge2-refused",
        "again-unchanged",
      ].join("\n"),
    );
  });

  it("is refused when the listener still accepts after it is closed, and the CA is not replaced", async () => {
    const result = await withInstaller(`${base(RECORDED)}
      mkdir -p "$state_directory/logs"
      remote_listening() { echo listening; }; without_lock() { :; }
      ensure_directory 700 root:root "$(client_ca_directory)"
      sh "$scripts_directory/client-certificate.sh" ca "$(client_ca_directory)" main
      cp "$(client_ca_directory)/ca.crt" "$WORK/old-ca.crt"
      mkdir -p "$etc_directory/rotate/trust/client"
      sh "$scripts_directory/client-certificate.sh" ca "$etc_directory/rotate/trust/client" main
      printf 'started=2026-12-14T17:00:00Z\\nstaged=sha256:x\\n' >"$state_directory/rotate"
      (rotate_client_ca) || echo "refused $?"
      cmp -s "$(client_ca_directory)/ca.crt" "$WORK/old-ca.crt" && echo old-ca-kept`);
    expect(result.output).toContain("the gate is not enforced. The rotation is committed");
    expect(result.output).toContain("refused 1\nold-ca-kept");
  });
});
