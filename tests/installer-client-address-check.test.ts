import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CHECK_LOGGER,
  CHECK_PATH,
  peerFrom,
  probe,
  seenAddresses,
} from "../deploy/scripts/client-address-check.mjs";

/**
 * The managed proxy's attended client-address check (ADR 0112 §2, ADR 0126): the check route the
 * installer adds beside the live sites, client-address-check.mjs (the check route's answer and its
 * access log), the record and its comparison with the configuration now, what every run, `status` and
 * the report say, and `verify-client-addresses` itself with Docker, the listener and the operator
 * stood in for. The pinned Caddy serving the route, and the whole command against a published
 * installation, are scripts/test-installer.sh's; the real second machine is the maintainer's, at S11.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const installerFile = path.join(repositoryRoot, "deploy", "ekklesia-install");
const execFileAsync = promisify(execFile);
const scratch: string[] = [];

afterAll(async () => {
  await Promise.all(scratch.map((directory) => rm(directory, { recursive: true, force: true })));
});

async function temporary(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-client-address-"));
  scratch.push(directory);
  return directory;
}

/**
 * Runs a script with the installer's functions loaded (its final `main "$@"` dropped), in $WORK: a
 * directory of its own, or the one given, so a second run sees what the first left.
 */
async function withInstaller(
  script: string,
  given?: string,
): Promise<{ code: number; output: string; work: string }> {
  const work = given ?? (await temporary());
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
    return { code: 0, output: stdout + stderr, work };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string; signal?: string };
    const code = failure.signal === "SIGKILL" ? 137 : (failure.code ?? 1);
    return { code, output: (failure.stdout ?? "") + (failure.stderr ?? ""), work };
  }
}

const INSTALLATION = "0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const TOKEN = "0123456789abcdef0123456789abcdef";
const CHECK = `/.well-known/ekklesia-client-address/${TOKEN}`;
// The moment, in seconds since the epoch, past which the check's route answers nothing.
const UNTIL = 1797733600;

// This host, as the stubs show it: a LAN address, loopback, and Docker's bridge. Docker's networks: the
// default bridge, the installation's ingress network and its public network.
const HOST = [
  "eth0 192.168.1.10/24 192.168.1.255",
  "lo 127.0.0.1/8 -",
  "docker0 172.17.0.1/16 172.17.255.255",
].join("\\n");
const NETWORKS = [
  "172.17.0.0/16 172.17.0.1",
  "10.249.221.0/24 -",
  "10.249.222.0/24 10.249.222.1",
].join("\\n");
const BINDING = "192.168.1.10:443/443/tcp 192.168.1.10:80/80/tcp";

const RECORD = [
  "verified-at=2026-12-19T12:00:00Z",
  "seen=192.168.1.20",
  "confirmed=192.168.1.20",
  "docker-version=29.9.3",
  "rootless=no",
  "userns=no",
  "listen=192.168.1.10",
  "listen-interface=eth0",
  "host-addresses=127.0.0.1/8 172.17.0.1/16 192.168.1.10/24",
  "docker-networks=10.249.221.0/24>- 10.249.222.0/24>10.249.222.1 172.17.0.0/16>172.17.0.1",
  `binding=${BINDING}`,
].join("\n");

const setup = (recorded = "", extra = "") =>
  [
    `checkout=${JSON.stringify(repositoryRoot)}; scripts_directory="$checkout/deploy/scripts"`,
    `instance=main; project=ekklesia-main; install_id=${INSTALLATION}; source_revision=rev; image_tag=ekklesia-main:development-0f3c2a1b`,
    'etc_root="$WORK/etc"; state_root="$WORK/state"; etc_directory="$etc_root/main"; state_directory="$state_root/main"',
    'mkdir -p "$etc_directory/managed-proxy" "$state_directory"',
    // Unprivileged, as CI runs it: ownership is the host's, never what these tests prove.
    "chown() { :; }",
    'ensure_directory() { mkdir -p -- "$3"; }',
    // The first line of a key is the one read: what a test gives comes first.
    `printf '%s\\n' ${extra} proxy=caddy origins=same private=no 'hostnames=ekklesia.example.org storage.example.org' ingress-subnet=10.249.221.0/24 certificates=http-01 listen-address=192.168.1.10 public-subnet=10.249.222.0/24 >"$etc_directory/network"`,
    "answers[PROXY]=caddy; answers[ORIGINS]=same; answers[PRIVATE]=no",
    "answers[HOSTNAME]=ekklesia.example.org; answers[STORAGE_HOSTNAME]=storage.example.org",
    recorded
      ? `printf '%b\\n' ${JSON.stringify(recorded)} >"$etc_directory/managed-proxy/client-addresses"`
      : "",
  ].join("\n");

// Docker and the host as they were when RECORD was made.
const stubs = (overrides: { version?: string; hosts?: string; binding?: string } = {}) =>
  [
    `docker_engine_version() { echo ${overrides.version ?? "29.9.3"}; }`,
    "docker_security() { echo 'rootless=no userns=no'; }",
    `host_ipv4_addresses() { printf '%b\\n' ${JSON.stringify(overrides.hosts ?? HOST)}; }`,
    `docker_ipv4_networks() { printf '%b\\n' ${JSON.stringify(NETWORKS)}; }`,
    `managed_published_binding() { echo ${JSON.stringify(overrides.binding ?? BINDING)}; }`,
  ].join("\n");

// --- client-address-check.mjs -------------------------------------------------------------------------

/** One line of the routing service's output, as the pinned Caddy writes the check's access log. */
function accessLine(address: string, uri = CHECK, status = 200, logger = CHECK_LOGGER): string {
  return JSON.stringify({
    level: "info",
    ts: 1797725628.8,
    logger,
    msg: "handled request",
    request: {
      remote_ip: address,
      remote_port: "54282",
      client_ip: address,
      proto: "HTTP/2.0",
      method: "GET",
      host: "ekklesia.example.org",
      uri,
    },
    bytes_read: 0,
    user_id: "",
    duration: 0.0004,
    size: 15,
    status,
  });
}

describe("client-address-check.mjs", () => {
  it("reads the check route's one answer, and nothing else, as an address", () => {
    expect(peerFrom("peer 192.168.1.20")).toBe("192.168.1.20");
    expect(peerFrom("peer 192.168.1.20\n")).toBe("192.168.1.20");
    for (const body of [
      "peer 999.1.1.1",
      "peer ::1",
      "Peer 192.168.1.20",
      "peer 192.168.1.20 x",
      "",
      undefined,
    ]) {
      expect(peerFrom(body), String(body)).toBeUndefined();
    }
    expect(CHECK_PATH.test(CHECK)).toBe(true);
    expect(CHECK_PATH.test("/.well-known/ekklesia-client-address/short")).toBe(false);
  });

  it("finds every address that asked for exactly the check's path, once each, in the order seen", () => {
    const lines = [
      accessLine("192.168.1.20"),
      '{"level":"info","logger":"tls.obtain","msg":"certificate obtained successfully"}',
      accessLine("192.168.1.21"),
      accessLine("192.168.1.20"),
      // Another path, another token, a refused answer, another logger, a malformed address or line.
      accessLine("192.168.1.30", "/api/v1/ready"),
      accessLine("192.168.1.31", `/.well-known/ekklesia-client-address/${"f".repeat(32)}`),
      accessLine("192.168.1.32", CHECK, 404),
      accessLine("192.168.1.33", CHECK, 200, "http.log.access.log0"),
      accessLine("192.168.1.400"),
      "not json {",
      "",
    ];
    expect(seenAddresses(lines, CHECK)).toEqual(["192.168.1.20", "192.168.1.21"]);
  });

  describe("probe", () => {
    let server: Server;
    let port: number;
    let ca: string;
    let body = "";
    let status = 200;

    beforeAll(async () => {
      const dir = await temporary();
      const run = (args: string[]) => execFileAsync("openssl", args, { cwd: dir });
      await run([
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:P-256",
        "-nodes",
        "-days",
        "2",
        "-subj",
        "/CN=TEST-ONLY CA",
        "-keyout",
        "ca.key",
        "-out",
        "ca.crt",
      ]);
      await run([
        "req",
        "-new",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:P-256",
        "-nodes",
        "-subj",
        "/CN=TEST-ONLY",
        "-keyout",
        "site.key",
        "-out",
        "site.csr",
      ]);
      await writeFile(
        path.join(dir, "ext"),
        "subjectAltName=DNS:ekklesia.example.org,IP:127.0.0.1\n",
      );
      await run([
        "x509",
        "-req",
        "-in",
        "site.csr",
        "-CA",
        "ca.crt",
        "-CAkey",
        "ca.key",
        "-CAcreateserial",
        "-days",
        "1",
        "-extfile",
        "ext",
        "-out",
        "site.crt",
      ]);
      ca = await readFile(path.join(dir, "ca.crt"), "utf8");
      server = createServer(
        {
          key: await readFile(path.join(dir, "site.key")),
          cert: await readFile(path.join(dir, "site.crt")),
        },
        (request, response) => {
          response.statusCode = request.url === CHECK ? status : 404;
          response.end(body || `peer ${request.socket.remoteAddress}`);
        },
      );
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      port = (server.address() as AddressInfo).port;
    });

    afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

    const ask = (host = "ekklesia.example.org", trust: "ca" | "public" = "ca") =>
      probe({
        host,
        address: "127.0.0.1",
        path: CHECK,
        ca: trust === "ca" ? ca : undefined,
        port,
        timeoutMs: 5_000,
      });

    it("answers with the address the route saw, the certificate verified for the host name", async () => {
      body = "";
      status = 200;
      expect(await ask()).toEqual({ peer: "127.0.0.1" });
      // An address-only trial's host is its address, which its certificate names.
      expect(await ask("127.0.0.1")).toEqual({ peer: "127.0.0.1" });
    });

    it("fails, and never counts it, for a certificate that does not hold, another answer, or no listener", async () => {
      body = "";
      status = 200;
      expect(await ask("ekklesia.example.org", "public")).toEqual({
        failed: "the certificate does not hold",
      });
      expect(await ask("other.example.org")).toEqual({ failed: "the certificate does not hold" });
      status = 404;
      expect(await ask()).toEqual({ failed: "status 404" });
      status = 200;
      body = "<html>the Dashboard</html>";
      expect(await ask()).toEqual({ failed: "not the check route's answer" });
      body = "";
      const closed = createServer();
      await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
      const unused = (closed.address() as AddressInfo).port;
      await new Promise<void>((resolve) => closed.close(() => resolve()));
      expect(
        await probe({
          host: "ekklesia.example.org",
          address: "127.0.0.1",
          path: CHECK,
          ca,
          port: unused,
        }),
      ).toEqual({ failed: "refused" });
    });
  });
});

// --- The check's route and the routing service's command ----------------------------------------------

describe("the check's route, beside the live sites", () => {
  it("is the written Caddyfile with one route, first in the main site, and its port 80 unlogged, nothing else changed", async () => {
    const result = await withInstaller(
      [
        setup(),
        'managed_caddyfile_content >"$(managed_directory)/Caddyfile"',
        `address_check_route ${TOKEN} ${UNTIL} >"$WORK/check"`,
        '{ diff "$(managed_directory)/Caddyfile" "$WORK/check" || true; } | { grep -c "^>" || true; }',
        '{ diff "$(managed_directory)/Caddyfile" "$WORK/check" || true; } | { grep -c "^<" || true; }',
        // Where they are: port 80 just before the main site, the route right after its line.
        'grep -B12 -A20 "^ekklesia.example.org {$" "$WORK/check"',
      ].join("\n"),
    );
    expect(result.code).toBe(0);
    const lines = result.output.split("\n");
    expect(lines.slice(0, 2)).toEqual(["32", "0"]);
    expect(lines.slice(2, 35).join("\n")).toBe(
      [
        "# The attended client-address check (ADR 0126): port 80 of the main site, answered exactly as the",
        "# routing service answers it by itself (a redirect to HTTPS that closes the connection), on a server",
        "# with no access log. Caddy would otherwise log there, under the check, every plain-HTTP request to",
        "# this site and every challenge a CA sends it: it gives its own port-80 redirects the log of the",
        "# HTTPS server, and answers challenges before any route can skip the log (#319).",
        "http://ekklesia.example.org {",
        "\theader Location https://{host}{uri}",
        "\trespond 308 {",
        "\t\tclose",
        "\t}",
        "}",
        "",
        "ekklesia.example.org {",
        "\t# The attended client-address check (ADR 0126), only while it runs and never past its hour: the",
        "\t# address this listener saw, to whoever asks for this one-time path, which alone is logged,",
        "\t# without headers.",
        "\t@ekklesiaClientAddressCheck {",
        `\t\tpath ${CHECK}`,
        `\t\texpression int({time.now.unix}) < ${UNTIL}`,
        "\t}",
        "\thandle @ekklesiaClientAddressCheck {",
        '\t\trespond "peer {remote_host}" 200',
        "\t}",
        `\t@ekklesiaNotClientAddressCheck not path ${CHECK}`,
        "\tlog_skip @ekklesiaNotClientAddressCheck",
        "\tlog ekklesia-client-address {",
        "\t\toutput stdout",
        "\t\tformat filter {",
        "\t\t\trequest>headers delete",
        "\t\t\trequest>tls delete",
        "\t\t\tresp_headers delete",
        "\t\t}",
        "\t}",
      ].join("\n"),
    );
  });

  it("goes in the API's site with split origins, and in an address-only trial's address, with that site's port 80", async () => {
    const split = await withInstaller(
      [
        setup(),
        "answers[ORIGINS]=split; answers[DASHBOARD_HOSTNAME]=dashboard.example.org",
        'managed_caddyfile_content >"$(managed_directory)/Caddyfile"',
        `address_check_route ${TOKEN} ${UNTIL} | grep -B1 "^\t# The attended client-address check" | head -n 1`,
        `address_check_route ${TOKEN} ${UNTIL} | grep -B1 "^\theader Location https://{host}{uri}$" | head -n 1`,
      ].join("\n"),
    );
    expect(split.output).toBe("ekklesia.example.org {\nhttp://ekklesia.example.org {\n");
    const trial = await withInstaller(
      [
        setup("", "certificates=private-ca address-only=yes storage-port=9443"),
        "answers[HOSTNAME]=192.168.1.10; answers[STORAGE_HOSTNAME]=192.168.1.10:9443",
        'managed_caddyfile_content >"$(managed_directory)/Caddyfile"',
        `address_check_route ${TOKEN} ${UNTIL} | grep -B1 "^\t# The attended client-address check" | head -n 1`,
        `address_check_route ${TOKEN} ${UNTIL} | grep -B1 "^\theader Location https://{host}{uri}$" | head -n 1`,
      ].join("\n"),
    );
    expect(trial.output).toBe("192.168.1.10 {\nhttp://192.168.1.10 {\n");
  });

  it("is refused when the main site is not in the written configuration exactly once, or without a moment to end", async () => {
    const result = await withInstaller(
      [
        setup(),
        "printf 'storage.example.org {\\n}\\n' >\"$(managed_directory)/Caddyfile\"",
        `address_check_route ${TOKEN} ${UNTIL} >/dev/null || echo "status $?"`,
        "printf 'ekklesia.example.org {\\n}\\nekklesia.example.org {\\n}\\n' >\"$(managed_directory)/Caddyfile\"",
        `address_check_route ${TOKEN} ${UNTIL} >/dev/null || echo "status $?"`,
        "printf 'ekklesia.example.org {\\n}\\n' >\"$(managed_directory)/Caddyfile\"",
        `address_check_route ${TOKEN} ${UNTIL} >/dev/null && echo "one site: status $?"`,
        `address_check_route ${TOKEN} >/dev/null || echo "status $?"`,
        `address_check_route ${TOKEN} soon >/dev/null || echo "status $?"`,
      ].join("\n"),
    );
    expect(result.output).toBe("status 1\nstatus 1\none site: status 0\nstatus 1\nstatus 1\n");
  });

  it("is served only once published, and only while its file exists: the routing service's command", async () => {
    const result = await withInstaller([setup(), "managed_start"].join("\n"));
    expect(result.output).toBe(
      "if [ -e /etc/caddy/managed/published ]; then if [ -e /etc/caddy/managed/client-check ]; then exec caddy run --config /etc/caddy/managed/client-check --adapter caddyfile; fi; exec caddy run --config /etc/caddy/managed/Caddyfile --adapter caddyfile; fi; exec caddy run --config /etc/caddy/managed/challenge.json",
    );
  });
});

// --- The record, compared with now ----------------------------------------------------------------------

describe("the recorded check, compared with the configuration now (ADR 0126, as ADR 0114's V1)", () => {
  const assess = (change = "", record = RECORD) =>
    withInstaller([setup(record), stubs(), change, "address_check_assessment"].join("\n"));

  it("is unverified with no record, or one without the moment it passed", async () => {
    expect(
      (await withInstaller([setup(), stubs(), "address_check_assessment"].join("\n"))).output,
    ).toBe("unverified -\n");
    expect(
      (await assess("", RECORD.replace(/^verified-at=.*$/mu, "verified-at=yesterday"))).output,
    ).toBe("unverified -\n");
  });

  it("holds when nothing it depends on changed, and while the routing service has no container", async () => {
    expect((await assess()).output).toBe("verified -\n");
    expect((await assess("managed_published_binding() { :; }")).output).toBe("verified -\n");
    // Recorded only, never compared: the host's other addresses and Docker's networks.
    expect(
      (
        await assess(
          "host_ipv4_addresses() { printf '%b\\n' 'eth0 192.168.1.10/24 -' 'eth1 10.0.0.5/24 -'; }",
        )
      ).output,
    ).toBe("verified -\n");
  });

  it("is due again, never verified under it, after Docker's version changed", async () => {
    expect((await assess("docker_engine_version() { echo 30.0.1; }")).output).toBe(
      "revalidate docker-version\n",
    );
  });

  it.each([
    [
      "another LISTEN_ADDRESS",
      RECORD.replace("listen=192.168.1.10", "listen=192.168.1.11"),
      "",
      "listen-address",
    ],
    ["a rootless daemon", RECORD, "docker_security() { echo 'rootless=yes userns=no'; }", "daemon"],
    ["user ids remapped", RECORD, "docker_security() { echo 'rootless=no userns=yes'; }", "daemon"],
    [
      "LISTEN_ADDRESS on another interface",
      RECORD,
      "host_ipv4_addresses() { printf '%b\\n' 'br0 192.168.1.10/24 -'; }",
      "listen-interface",
    ],
    [
      "LISTEN_ADDRESS no longer this host's",
      RECORD,
      "host_ipv4_addresses() { printf '%b\\n' 'eth0 192.168.1.11/24 -'; }",
      "listen-interface",
    ],
    [
      "another binding",
      RECORD,
      "managed_published_binding() { echo 0.0.0.0:443/443/tcp; }",
      "binding",
    ],
    [
      "a record of another binding",
      RECORD.replace(`binding=${BINDING}`, "binding=none"),
      "",
      "binding",
    ],
    ["an unreadable configuration", RECORD, "docker_engine_version() { return 1; }", "unreadable"],
    ["an unreadable binding", RECORD, "managed_published_binding() { return 1; }", "unreadable"],
  ])("no longer holds with %s", async (_what, record, change, expected) => {
    expect((await assess(change, record)).output).toBe(`unverified ${expected}\n`);
  });
});

describe("what every run, status and the report say", () => {
  const say = (record: string, change = "", published = true) =>
    withInstaller(
      [
        setup(record),
        stubs(),
        `managed_published() { ${published ? "return 0" : "return 1"}; }`,
        change,
        'a="$(address_check_assessment)"',
        'echo "words: $(address_check_words "$a")"',
        'echo "report: {$(address_check_report_fields "$a")}"',
      ].join("\n"),
    );

  it("says unverified, and how to check, with no record; the report says nothing more", async () => {
    expect((await say("")).output).toBe(
      [
        "words: client addresses unverified: audit attribution reduced. The listener trusts no forwarding header, and rate limiting stays on (ADR 0112 §2). Check them from another machine: ekklesia-install verify-client-addresses (ADR 0126)",
        "report: {}",
        "",
      ].join("\n"),
    );
    expect((await say("", "", false)).output).toContain(
      "rate limiting stays on (ADR 0112 §2). Once published, check them from another machine: ekklesia-install verify-client-addresses (ADR 0126)",
    );
  });

  it("says verified, when and from where; the report gives when", async () => {
    expect((await say(RECORD)).output).toBe(
      [
        "words: client addresses verified on 2026-12-19T12:00:00Z, from 192.168.1.20, by the attended check from another machine (ADR 0126). The listener trusts no forwarding header, and rate limiting is unchanged",
        'report: {,"clientAddressesCheckedAt":"2026-12-19T12:00:00Z"}',
        "",
      ].join("\n"),
    );
  });

  it("asks for the check again after Docker's version changed", async () => {
    const result = await say(RECORD, "docker_engine_version() { echo 30.0.1; }");
    expect(result.output).toBe(
      [
        "words: client addresses verified on 2026-12-19T12:00:00Z under Docker 29.9.3, which has since changed to 30.0.1, so not verified under it: repeat the attended check, ekklesia-install verify-client-addresses (ADR 0126). The listener trusts no forwarding header, and rate limiting is unchanged",
        'report: {,"clientAddressesCheckedAt":"2026-12-19T12:00:00Z","clientAddressesReason":"docker-version"}',
        "",
      ].join("\n"),
    );
  });

  it("says unverified, and why the earlier check no longer holds", async () => {
    const result = await say(
      RECORD,
      "host_ipv4_addresses() { printf '%b\\n' 'br0 192.168.1.10/24 -'; }",
    );
    expect(result.output).toBe(
      [
        "words: client addresses unverified: audit attribution reduced; the check of 2026-12-19T12:00:00Z no longer holds, as LISTEN_ADDRESS is on another interface, or no longer this host's. The listener trusts no forwarding header, and rate limiting stays on (ADR 0112 §2). Check them from another machine: ekklesia-install verify-client-addresses (ADR 0126)",
        'report: {,"clientAddressesCheckedAt":"2026-12-19T12:00:00Z","clientAddressesReason":"listen-interface"}',
        "",
      ].join("\n"),
    );
  });

  it("puts the state in the report's managedProxy section", async () => {
    const result = await withInstaller(
      [
        setup(RECORD),
        stubs(),
        "managed_published() { return 0; }",
        "leaf_hostnames() { printf '%s\\n' ekklesia.example.org; }",
        'mkdir -p "$state_directory/managed-proxy"',
        'managed_report_section ""',
      ].join("\n"),
    );
    const section = JSON.parse(result.output) as Record<string, unknown>;
    expect(section).toMatchObject({
      phase: "published",
      clientAddresses: "verified",
      clientAddressesCheckedAt: "2026-12-19T12:00:00Z",
    });
    expect(section).not.toHaveProperty("clientAddressesReason");
  });
});

describe("which addresses count as a visitor's", () => {
  it("never this host's own, loopback, or Docker's, and nothing when either list cannot be read", async () => {
    const result = await withInstaller(
      [
        setup(),
        stubs(),
        'for a in 192.168.1.10 127.0.0.1 172.17.0.1 172.17.0.9 10.249.222.1 10.249.221.40 192.168.1.20 203.0.113.7; do echo "$a $(address_check_kind "$a")"; done',
        "host_ipv4_addresses() { return 1; }",
        'echo "unreadable $(address_check_kind 192.168.1.20)"',
      ].join("\n"),
    );
    expect(result.output).toBe(
      [
        "192.168.1.10 local",
        "127.0.0.1 local",
        "172.17.0.1 local",
        "172.17.0.9 docker",
        "10.249.222.1 docker",
        "10.249.221.40 docker",
        "192.168.1.20 visitor",
        "203.0.113.7 visitor",
        "unreadable unknown",
        "",
      ].join("\n"),
    );
  });
});

// --- verify-client-addresses ----------------------------------------------------------------------------

/**
 * The command with Docker, the listener and the operator stood in for: the routing service's restarts
 * are noted (with the route or without), this host's own request is seen from Docker's bridge, and
 * $WORK/logs is what the routing service printed. The operator's lines come from $WORK/input.
 */
const command = (
  options: { logs?: string[]; input?: string; record?: string; change?: string } = {},
) =>
  [
    setup(options.record ?? ""),
    stubs(),
    `printf '%s\\n' ${(options.logs ?? [accessLine("192.168.1.20")]).map((line) => JSON.stringify(line)).join(" ")} >"$WORK/logs"`,
    `printf '%b' ${JSON.stringify(options.input ?? "\\n192.168.1.20\\n")} >"$WORK/input"`,
    'exec {operator_input}<"$WORK/input"',
    `openssl() { if [[ "$1 $2" == "rand -hex" ]]; then echo ${TOKEN}; else command openssl "$@"; fi; }`,
    'managed_caddyfile_content >"$(managed_directory)/Caddyfile"',
    "address_check_setup() { :; }",
    "managed_published() { return 0; }",
    "healthy() { return 0; }",
    "managed_runs_current_start() { return 0; }",
    "managed_service_id() { echo routing; }",
    'address_check_restart() { if [[ -e "$(address_check_route_file)" ]]; then echo with; else echo without; fi >>"$WORK/restarts"; }',
    'docker() { case "$1" in inspect) echo true ;; logs) cat "$WORK/logs" ;; *) return 1 ;; esac; }',
    "address_check_probe() { echo 'peer 172.17.0.1'; }",
    'address_check_seen() { node "$scripts_directory/client-address-check.mjs" seen "$1"; }',
    "refresh_managed_report() { :; }",
    "managed_check_lines() { :; }",
    options.change ?? "",
    "status=0; (command_verify_client_addresses) 2>&1 || status=$?",
    'echo "status $status"',
    'echo "restarts: $(cat "$WORK/restarts" 2>/dev/null | paste -sd " " -)"',
    'echo "left: $(cd "$(managed_directory)" && ls -A | grep -v "^Caddyfile$" | paste -sd " " -)"',
  ].join("\n");

describe("verify-client-addresses (ADR 0126)", () => {
  it("records what the listener saw from the second machine, with the configuration, then removes the route", async () => {
    const result = await withInstaller(command());
    expect(result.output).toContain(
      "From this host, the listener sees 172.17.0.1, this host's own address. Another machine must be seen with its own.",
    );
    expect(result.output).toContain(
      `  curl --resolve ekklesia.example.org:443:192.168.1.10 https://ekklesia.example.org${CHECK}`,
    );
    expect(result.output).toContain("  192.168.1.20, another machine's address");
    expect(result.output).toContain("Client addresses: client addresses verified on ");
    expect(result.output).toMatch(/status 0\nrestarts: with without\nleft: client-addresses\n$/u);
    const record = await readFile(
      path.join(result.work, "etc/main/managed-proxy/client-addresses"),
      "utf8",
    );
    expect(record).toMatch(
      /^verified-at=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\nseen=192\.168\.1\.20\nconfirmed=192\.168\.1\.20\n/u,
    );
    expect(record).toContain(
      [
        "docker-version=29.9.3",
        "rootless=no",
        "userns=no",
        "listen=192.168.1.10",
        "listen-interface=eth0",
        "host-addresses=127.0.0.1/8 172.17.0.1/16 192.168.1.10/24",
        "docker-networks=172.17.0.0/16>172.17.0.1 10.249.221.0/24>- 10.249.222.0/24>10.249.222.1",
        `binding=${BINDING}`,
      ].join("\n"),
    );
  });

  it("tells the second machine which CA to trust when the sites' certificates come from the site CA", async () => {
    const result = await withInstaller(command({ change: "managed_private_ca() { return 0; }" }));
    expect(result.output).toContain(
      `  curl --cacert <CA file> --resolve ekklesia.example.org:443:192.168.1.10 https://ekklesia.example.org${CHECK}`,
    );
    expect(result.output).toContain(
      "  where <CA file> is the site CA, as ekklesia-install site-ca export --instance main --out FILE writes it.",
    );
  });

  it.each([
    [
      "this host's own request seen as a visitor's",
      { change: "address_check_probe() { echo 'peer 192.168.1.20'; }" },
      "from this host, the listener saw 192.168.1.20, another machine's address, so the check cannot tell this host from a visitor",
    ],
    [
      "this host's own request not answered",
      { change: "address_check_probe() { echo 'failed refused'; return 69; }" },
      "from this host, the check address did not answer as it must (refused)",
    ],
    [
      "nothing seen from another machine",
      { logs: ['{"logger":"tls.renew"}'] },
      "no request from another machine was seen",
    ],
    [
      "a typed address the listener did not see",
      { input: "\\n192.168.1.99\\n" },
      "the address typed is not one the listener saw",
    ],
    ["a bare yes", { input: "\\nyes\\n" }, "the address typed is not one the listener saw"],
    ["no operator", { input: "" }, "the command needs a person to answer it"],
    [
      "LISTEN_ADDRESS moving to another interface before the confirmation",
      {
        change: [
          'address_check_read() { if [[ "$1" == Type* ]]; then touch "$WORK/confirming"; printf -v "$2" 192.168.1.20; else printf -v "$2" ""; fi; }',
          `host_ipv4_addresses() { if [[ -e "$WORK/confirming" ]]; then printf '%b\\n' 'br0 192.168.1.10/24 -'; else printf '%b\\n' ${JSON.stringify(HOST)}; fi; }`,
        ].join("\n"),
      },
      "the configuration the result depends on changed during the check",
    ],
    [
      "Docker's version changing before the confirmation",
      {
        change: [
          'address_check_read() { if [[ "$1" == Type* ]]; then touch "$WORK/confirming"; printf -v "$2" 192.168.1.20; else printf -v "$2" ""; fi; }',
          'docker_engine_version() { if [[ -e "$WORK/confirming" ]]; then echo 30.0.1; else echo 29.9.3; fi; }',
        ].join("\n"),
      },
      "the configuration the result depends on changed during the check",
    ],
  ])("records nothing, and removes the route, with %s", async (_what, options, message) => {
    const result = await withInstaller(command(options));
    expect(result.output).toContain(`ekklesia-install: ${message}`);
    expect(result.output).toContain(
      "Nothing was recorded; the check address is removed, and the routing service serves the sites as before.",
    );
    expect(result.output).toMatch(/status 1\nrestarts: with without\nleft: \n$/u);
  });

  it("serves its address an hour at most: the route itself ends then, and an answer that does not come by then ends the check", async () => {
    // The clock reads UNTIL - 3600 when the route is added, then the given moment at every later
    // reading. The restart with the route keeps the route as the routing service reads it.
    const start = UNTIL - 3600;
    const clock = (later: number) =>
      `date() { if [[ "$*" == +%s ]]; then cat "$WORK/clock" 2>/dev/null || echo ${start}; echo ${later} >"$WORK/clock"; else command date "$@"; fi; }`;
    const kept =
      'address_check_restart() { if [[ -e "$(address_check_route_file)" ]]; then echo with; cp "$(address_check_route_file)" "$WORK/served"; else echo without; fi >>"$WORK/restarts"; }';
    const late =
      "ekklesia-install: the check was not finished within 60 minutes, the longest its address may serve: run this command again when the second machine is at hand. Nothing was recorded;";
    const over = await withInstaller(
      command({ record: RECORD, change: `${clock(UNTIL)}\n${kept}` }),
    );
    expect(over.output).toContain(late);
    expect(over.output).not.toContain("The listener saw");
    expect(over.output).toMatch(/status 1\nrestarts: with without\nleft: client-addresses\n$/u);
    // The routing service stops answering at that moment by its own clock, whatever becomes of the
    // command: the route's matcher carries it.
    const served = await readFile(path.join(over.work, "served"), "utf8");
    expect(served).toContain(`\t\tpath ${CHECK}\n\t\texpression int({time.now.unix}) < ${UNTIL}\n`);
    // One second left, and nobody answers: the wait itself ends.
    const waiting = await withInstaller(
      command({
        change: `${clock(UNTIL - 1)}\nmkfifo "$WORK/fifo"; exec {operator_input}<>"$WORK/fifo"`,
      }),
    );
    expect(waiting.output).toContain(late);
    expect(waiting.output).toMatch(/status 1\nrestarts: with without\nleft: \n$/u);
  });

  it("keeps an earlier result through a check the operator did not finish", async () => {
    const result = await withInstaller(command({ record: RECORD, input: "\\n192.168.1.99\\n" }));
    expect(result.output).toMatch(/status 1\nrestarts: with without\nleft: client-addresses\n$/u);
  });

  it("removes an earlier result when the listener sees this host's or Docker's address for a request", async () => {
    for (const address of ["192.168.1.10", "10.249.222.1"]) {
      const result = await withInstaller(
        command({ record: RECORD, logs: [accessLine("192.168.1.20"), accessLine(address)] }),
      );
      expect(result.output, address).toContain(
        `ekklesia-install: the listener saw ${address}, which is this host's address or Docker's: the request was made on this server, or Docker's publication replaces visitors' addresses here. Any earlier result is removed.`,
      );
      expect(result.output, address).toMatch(/status 1\nrestarts: with without\nleft: \n$/u);
    }
  });

  it("is refused before anything changes until published, or with a routing service of an earlier installer", async () => {
    const unpublished = await withInstaller(
      command({ change: "managed_published() { return 1; }" }),
    );
    expect(unpublished.output).toContain(
      "ekklesia-install: instance main is not published yet: the check runs beside the live sites, so it comes after publish, the install run's last step. Nothing was changed.",
    );
    expect(unpublished.output).toMatch(/status 1\nrestarts: \nleft: \n$/u);
    const older = await withInstaller(
      command({ change: "managed_runs_current_start() { return 1; }" }),
    );
    expect(older.output).toContain(
      "ekklesia-install: instance main's routing service is not running healthy with this installer's configuration: run the installer (install) first. Nothing was changed.",
    );
    expect(older.output).toMatch(/status 1\nrestarts: \nleft: \n$/u);
  });

  it("says so, and leaves the marker for the next run, when the routing service does not come back without the route", async () => {
    const result = await withInstaller(
      command({
        input: "\\n192.168.1.99\\n",
        change:
          'address_check_restart() { if [[ -e "$(address_check_route_file)" ]]; then echo with >>"$WORK/restarts"; else echo without >>"$WORK/restarts"; return 1; fi; }',
      }),
    );
    expect(result.output).toContain(
      "Nothing was recorded, and the routing service was not confirmed running without the check address (it did not come back healthy within 90 seconds, or Docker could not say its state): check it (docker logs ekklesia-main-routing-1), then run the installer, which removes it. The check address answers nothing past its hour in any case.",
    );
    expect(result.output).toMatch(
      /status 1\nrestarts: with without\nleft: client-check-under-way\n$/u,
    );
  });

  it("leaves the marker and the route when cut off, and the next command, run or hourly task removes the route", async () => {
    const cut = await withInstaller(
      [command({ change: "EKKLESIA_INSTALL_FAULT=client-check:serving" })].join("\n"),
    );
    expect(cut.output).toContain("ekklesia-install: fault injected at client-check:serving");
    const left = await withInstaller(
      [
        setup(),
        'echo "left: $(cd "$(managed_directory)" && ls -A | grep -v "^Caddyfile$" | paste -sd " " -)"',
        "managed_service_id() { echo routing; }",
        'docker() { [[ "$1" == inspect ]] && echo true; }',
        'address_check_restart() { if [[ -e "$(address_check_route_file)" ]]; then echo with; else echo without; fi >>"$WORK/restarts"; }',
        'address_check_leftover; echo "status $?"',
        'echo "restarts: $(cat "$WORK/restarts" 2>/dev/null | paste -sd " " -)"',
        'echo "left: $(cd "$(managed_directory)" && ls -A | grep -v "^Caddyfile$" | paste -sd " " -)"',
        'address_check_leftover; echo "again $?"',
      ].join("\n"),
      cut.work,
    );
    expect(left.output).toBe(
      [
        "left: client-check client-check-under-way",
        "    An interrupted client-address check's address was removed, and the routing service started again without it.",
        "status 0",
        "restarts: with without",
        "left: ",
        "again 0",
        "",
      ].join("\n"),
    );
  });

  it("keeps the marker, and says so, unless Docker says the routing service is stopped or it came back without the route", async () => {
    for (const inspect of ["return 1", "echo", "echo restarting"]) {
      const result = await withInstaller(
        [
          setup(),
          'touch "$(address_check_marker)" "$(address_check_route_file)"',
          "managed_service_id() { echo routing; }",
          `docker() { [[ "$1" == inspect ]] && { ${inspect}; }; }`,
          'address_check_restart() { echo restarted >>"$WORK/restarts"; }',
          "status=0; end_address_check || status=$?",
          'echo "status $status restarts: $(cat "$WORK/restarts" 2>/dev/null)"',
          'echo "left: $(cd "$(managed_directory)" && ls -A | paste -sd " " -)"',
          "status=0; (address_check_failed 'the address typed is not one the listener saw') 2>&1 || status=$?",
          'echo "failed $status"',
        ].join("\n"),
      );
      expect(result.output, inspect).toBe(
        [
          "status 1 restarts: ",
          "left: client-check-under-way",
          "ekklesia-install: the address typed is not one the listener saw. Nothing was recorded, and the routing service was not confirmed running without the check address (it did not come back healthy within 90 seconds, or Docker could not say its state): check it (docker logs ekklesia-main-routing-1), then run the installer, which removes it. The check address answers nothing past its hour in any case.",
          "failed 1",
          "",
        ].join("\n"),
      );
    }
    // No container at all: nothing serves the route.
    const none = await withInstaller(
      [
        setup(),
        'touch "$(address_check_marker)" "$(address_check_route_file)"',
        "managed_service_id() { :; }",
        "docker() { return 1; }",
        'end_address_check; echo "status $?"',
        'echo "left: $(cd "$(managed_directory)" && ls -A | paste -sd " " -)"',
      ].join("\n"),
    );
    expect(none.output).toBe("status 0\nleft: \n");
  });

  it("a stopped routing service is not started by the removal; it starts without the route", async () => {
    const result = await withInstaller(
      [
        setup(),
        'touch "$(address_check_marker)" "$(address_check_route_file)"',
        "managed_service_id() { echo routing; }",
        'docker() { [[ "$1" == inspect ]] && echo false; }',
        'address_check_restart() { echo restarted >>"$WORK/restarts"; }',
        'end_address_check; echo "status $? restarts: $(cat "$WORK/restarts" 2>/dev/null)"',
        'echo "left: $(cd "$(managed_directory)" && ls -A | paste -sd " " -)"',
      ].join("\n"),
    );
    expect(result.output).toBe("status 0 restarts: \nleft: \n");
  });

  it("is only for the managed proxy, and removes an interrupted check's route before anything else", async () => {
    const setupScript = (proxy: string) =>
      [
        setup(),
        `sed -i 's/^proxy=.*/proxy=${proxy}/' "$etc_directory/network"`,
        "require_root() { :; }",
        "take_lock() { :; }",
        "installation_id() { echo id; }",
        "owned_directory() { return 0; }",
        "refuse_fenced_instance() { :; }",
        "refuse_upgrading_instance() { :; }",
        "refuse_rotating_instance() { :; }",
        "add_ingress_overlay() { :; }",
        'mkdir -p "$etc_directory/env" && printf "EKKLESIA_IDENTITY_BASE_URL=https://ekklesia.example.org\\nS3_DELIVERY_ENDPOINT=https://storage.example.org\\n" >"$etc_directory/env/ekklesia.env"',
        'touch "$(address_check_marker)" "$(address_check_route_file)"',
        "managed_service_id() { echo routing; }",
        'docker() { [[ "$1" == inspect ]] && echo true; }',
        'address_check_restart() { echo restarted >>"$WORK/restarts"; }',
        "status=0; (address_check_setup) 2>&1 || status=$?",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: a bash expansion, not a template
        'echo "status $status host ${answers[HOSTNAME]}"',
        'echo "restarts: $(cat "$WORK/restarts" 2>/dev/null)"',
      ].join("\n");
    const other = await withInstaller(setupScript("other"));
    expect(other.output).toBe(
      "ekklesia-install: instance main does not use the managed proxy (PROXY=caddy), whose client addresses this checks (ADR 0112 §2). Nothing was changed.\nstatus 1 host ekklesia.example.org\nrestarts: \n",
    );
    const caddy = await withInstaller(setupScript("caddy"));
    expect(caddy.output).toBe(
      "An interrupted check's address was removed, and the routing service started again without it.\nstatus 0 host ekklesia.example.org\nrestarts: restarted\n",
    );
  });
});

describe("the installer's own text", () => {
  it("names the command in its usage, and runs it", async () => {
    const code = await readFile(installerFile, "utf8");
    expect(code).toContain(
      "       ekklesia-install verify-client-addresses [--answers FILE] [--instance NAME]\n",
    );
    expect(code).toContain("  verify-client-addresses) command_verify_client_addresses ;;\n");
    // Every install run removes an interrupted check's route before any step, and the hourly task too.
    expect(code).toMatch(/ {2}remote_preflight\n {2}address_check_leftover \|\|\n/u);
    expect(code).toMatch(
      /managed_proxy \|\| return 0\n[^\n]*\n {2}if ! address_check_leftover; then\n/u,
    );
  });
});
