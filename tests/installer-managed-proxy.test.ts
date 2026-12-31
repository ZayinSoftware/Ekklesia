import { execFile } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:tls";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  certificates,
  chainsTo,
  datesState,
  ERROR_WITHIN_MS,
  errorWithin,
  issuerMatches,
  judge,
  parseEndpoint,
} from "../deploy/scripts/acme-check.mjs";

/**
 * PROXY=caddy, the managed proxy (ADR 0112, slice S3b-2), with Docker and the host stubbed: the ACME
 * endpoint on main and how only the installer suite's test source replaces it, CERTIFICATES' and
 * LISTEN_ADDRESS' answers and every refusal §2 names, what the installer writes (the routing service's
 * two configurations and its overlay), the publication check's expected set, the certificate events it
 * reads, and acme-check.mjs, which judges each certificate by name, chain, issuer and date (§6). The
 * whole path, with Pebble, is proved by scripts/test-installer.sh.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const installerFile = path.join(repositoryRoot, "deploy", "ekklesia-install");
const checkScript = path.join(repositoryRoot, "deploy", "scripts", "acme-check.mjs");
const endpointFile = path.join(repositoryRoot, "deploy", "acme-endpoint.conf");
const execFileAsync = promisify(execFile);
const scratch: string[] = [];

afterAll(async () => {
  await Promise.all(scratch.map((directory) => rm(directory, { recursive: true, force: true })));
});

async function temporary(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-managed-proxy-"));
  scratch.push(directory);
  return directory;
}

const INSTALLATION = "0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const LETS_ENCRYPT = "https://acme-v02.api.letsencrypt.org/directory";

/** Runs a script with the installer's functions loaded (its final `main "$@"` dropped), in $WORK. */
async function withInstaller(script: string): Promise<{ code: number; output: string }> {
  const work = await temporary();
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

// This host, as the stubs show it: a LAN address, loopback, Docker's bridge, and one public address.
const HOST = [
  "eth0 192.168.1.10/24 192.168.1.255",
  "lo 127.0.0.1/8 -",
  "docker0 172.17.0.1/16 172.17.255.255",
  "eth2 198.51.100.5/24 198.51.100.255",
].join("\\n");
const NETWORKS = ["172.17.0.0/16 172.17.0.1", "10.249.221.0/24 -"].join("\\n");

const stubs = (
  overrides: { security?: string; hosts?: string; networks?: string; listening?: string } = {},
) =>
  [
    `docker_security() { printf '%s\\n' ${JSON.stringify(overrides.security ?? "rootless=no userns=no")}; }`,
    `host_ipv4_addresses() { printf '%b\\n' ${JSON.stringify(overrides.hosts ?? HOST)}; }`,
    `docker_ipv4_networks() { printf '%b\\n' ${JSON.stringify(overrides.networks ?? NETWORKS)}; }`,
    // ss -Hltn's columns: state, queues, local address and port, peer.
    `ss() { printf '%b' ${JSON.stringify(overrides.listening ?? "")}; }`,
  ].join("\n");

const base = (recorded = "", checkout = repositoryRoot) =>
  [
    `checkout=${JSON.stringify(checkout)}; scripts_directory="$checkout/deploy/scripts"`,
    `instance=main; project=ekklesia-main; install_id=${INSTALLATION}; source_revision=rev; image_tag=ekklesia-main:development-0f3c2a1b`,
    'etc_root="$WORK/etc"; state_root="$WORK/state"; etc_directory="$etc_root/main"; state_directory="$state_root/main"',
    'mkdir -p "$etc_directory" "$state_directory/steps"',
    // Unprivileged, as CI runs it: ownership is the host's, never what these tests prove.
    "chown() { :; }",
    'ensure_directory() { mkdir -p -- "$3"; }',
    recorded ? `printf '%b\\n' ${JSON.stringify(recorded)} >"$etc_directory/network"` : "",
  ].join("\n");

const RECORDED =
  "proxy=caddy\norigins=same\ndashboard-hostname=\nprivate=no\nhostnames=ekklesia.example.org storage.example.org\ningress-subnet=10.249.221.0/24\ncertificates=http-01\nlisten-address=192.168.1.10\npublic-subnet=10.249.222.0/24";

const managedAnswers = [
  "answers[PROXY]=caddy; answers[ORIGINS]=same; answers[PRIVATE]=no",
  "answers[HOSTNAME]=ekklesia.example.org; answers[STORAGE_HOSTNAME]=storage.example.org",
].join("\n");

// --- The ACME endpoint (ADR 0112 §3, §9) ---------------------------------------------------------------

describe("the ACME endpoint", () => {
  it("is Let's Encrypt's production directory on main, and nothing else: no test roots, no other CA", async () => {
    expect(parseEndpoint(await readFile(endpointFile, "utf8"))).toEqual({
      directory: LETS_ENCRYPT,
      issuer: "O=Let's Encrypt",
    });
  });

  it("has the same keys for the installer and for the certificate check, the DNS test server's included", async () => {
    // The check reads the endpoint file itself: a key the installer takes and the check refuses makes
    // every check of that checkout fail, and every name read as not verified.
    const installer = await readFile(installerFile, "utf8");
    const listed = /\|\(([a-z|-]+)\)=\.\+\)\$' "\$file"/u.exec(installer)?.[1];
    expect(listed).toBeDefined();
    const keys = (listed ?? "").split("|").sort();
    expect(keys).toContain("dns-resolvers");
    const values = Object.fromEntries(
      keys.map((key) => [
        key,
        key === "directory"
          ? "https://192.0.2.1:14001/dir"
          : key === "issuer"
            ? "CN=Pebble Intermediate CA*"
            : key === "renew-interval"
              ? "10s"
              : key === "dns-resolvers"
                ? "192.0.2.1:5353"
                : `deploy/acme-endpoint.test/${key}.pem`,
      ]),
    );
    const text = keys.map((key) => `${key}=${values[key]}`).join("\n");
    expect(parseEndpoint(text)).toEqual(values);
  });

  it("is read from the checkout alone: the installer names no directory of its own, and reads no answer or environment for it", async () => {
    const installer = await readFile(installerFile, "utf8");
    // The one other mention is the report's name for it.
    expect(installer.split(LETS_ENCRYPT.replace("/directory", "")).length - 1).toBe(1);
    expect(installer).not.toMatch(/ACME_(DIRECTORY|CA|ROOTS|ENDPOINT)=?["$]/u);
    expect(installer).not.toContain("acme_ca");
    expect(installer).toContain("readonly ACME_ENDPOINT_FILE=deploy/acme-endpoint.conf");
  });

  /** A checkout copy whose endpoint is the given text, with test roots beside it. */
  async function testCheckout(endpoint: string): Promise<string> {
    const checkout = await temporary();
    await mkdir(path.join(checkout, "deploy", "scripts"), { recursive: true });
    await mkdir(path.join(checkout, "test-roots"));
    for (const name of ["Caddyfile.example", "Caddyfile.split.example", "compose.proxy.yaml"]) {
      await cp(path.join(repositoryRoot, "deploy", name), path.join(checkout, "deploy", name));
    }
    await writeFile(path.join(checkout, "deploy", "acme-endpoint.conf"), endpoint);
    await writeFile(path.join(checkout, "test-roots", "directory.pem"), "TEST ROOT\n");
    await writeFile(path.join(checkout, "test-roots", "public.pem"), "TEST ROOT\n");
    return checkout;
  }

  const TEST_ENDPOINT = [
    "# test source",
    "directory=https://192.0.2.5:14000/dir",
    "issuer=CN=Pebble Intermediate CA*",
    "directory-roots=test-roots/directory.pem",
    "public-roots=test-roots/public.pem",
    "renew-interval=10s",
    "",
  ].join("\n");

  it("swapped in a test source, carries the test CA, its roots and renewal interval into both configurations", async () => {
    const checkout = await testCheckout(TEST_ENDPOINT);
    const result = await withInstaller(
      `${base(RECORDED, checkout)}\n${managedAnswers}\nacme_endpoint_valid && echo valid\nacme_storage_key; echo\nmanaged_challenge_content\necho ===\nmanaged_caddyfile_content`,
    );
    expect(result.code, result.output).toBe(0);
    const [head = "", caddyfile = ""] = result.output.split("===\n");
    const [valid, key, ...json] = head.split("\n");
    expect(valid).toBe("valid");
    expect(key).toBe("192.0.2.5-14000-dir");
    const issuer = JSON.parse(json.join("\n")).apps.tls.automation;
    expect(issuer.renew_interval).toBe("10s");
    expect(issuer.policies[0].issuers[0]).toMatchObject({
      ca: "https://192.0.2.5:14000/dir",
      trusted_roots_pem_files: ["/etc/caddy/managed/directory-roots.pem"],
    });
    expect(caddyfile).toContain(
      "\tcert_issuer acme https://192.0.2.5:14000/dir {\n\t\tdisable_tlsalpn_challenge\n\t\ttrusted_roots /etc/caddy/managed/directory-roots.pem\n\t}\n\trenew_interval 10s\n",
    );
  });

  it.each([
    ["an unknown key", `${TEST_ENDPOINT}email=someone@example.org\n`],
    ["a key given twice", `${TEST_ENDPOINT}directory=https://192.0.2.6/dir\n`],
    [
      "a plain-HTTP directory",
      TEST_ENDPOINT.replace("https://192.0.2.5:14000", "http://192.0.2.5"),
    ],
    [
      "roots outside the checkout",
      TEST_ENDPOINT.replace("test-roots/public.pem", "../etc/roots.pem"),
    ],
    [
      "roots that are not there",
      TEST_ENDPOINT.replace("test-roots/public.pem", "test-roots/gone.pem"),
    ],
    ["a renewal interval in minutes", TEST_ENDPOINT.replace("10s", "10m")],
    ["no issuer", TEST_ENDPOINT.replace("issuer=CN=Pebble Intermediate CA*\n", "")],
  ])("is refused with %s", async (_, text) => {
    const checkout = await testCheckout(text);
    const result = await withInstaller(
      `${base(RECORDED, checkout)}\nacme_endpoint_valid && echo valid || echo refused`,
    );
    expect(result.output).toBe("refused\n");
  });
});

// --- Answers (ADR 0112 §1, §2) ----------------------------------------------------------------------

describe("CERTIFICATES' and LISTEN_ADDRESS' forms", () => {
  const valid = (key: string, value: string) =>
    withInstaller(`valid_answer ${key} ${JSON.stringify(value)} && echo valid`);

  it.each([
    ["CERTIFICATES", "http-01"],
    ["CERTIFICATES", "dns-01"],
    ["CERTIFICATES", "private-ca"],
    ["LISTEN_ADDRESS", "192.168.1.10"],
    ["LISTEN_ADDRESS", "203.0.113.4"],
  ])("accepts %s=%s", async (key, value) => {
    expect((await valid(key, value)).output).toBe("valid\n");
  });

  it.each([
    ["CERTIFICATES", "", "CERTIFICATES must be http-01, dns-01 or private-ca"],
    ["CERTIFICATES", "tls-alpn-01", "CERTIFICATES must be http-01, dns-01 or private-ca"],
    ["LISTEN_ADDRESS", "0.0.0.0", "never 0.0.0.0"],
    ["LISTEN_ADDRESS", "ekklesia.example.org", "never a host name"],
    ["LISTEN_ADDRESS", "192.168.1.10:443", "LISTEN_ADDRESS's IPv6 form is deferred"],
    ["LISTEN_ADDRESS", "2001:db8::1", "LISTEN_ADDRESS's IPv6 form is deferred (ADR 0112 §2)"],
    ["LISTEN_ADDRESS", "192.168.01.10", "LISTEN_ADDRESS must be one IPv4 address of this host"],
  ])("refuses %s=%s", async (key, value, message) => {
    const result = await valid(key, value);
    expect(result.output).toContain(message);
    expect(result.output).not.toContain("valid\n");
  });
});

describe("what PROXY=caddy may be given (ADR 0112 §1, §2), refused before anything is made", () => {
  const resolve = (
    answersScript: string,
    options: Parameters<typeof stubs>[0] = {},
    recorded = "",
    privateMode = "no",
  ) =>
    withInstaller(
      [
        base(recorded),
        stubs(options),
        `answers[PROXY]=caddy; answers[PRIVATE]=${privateMode}`,
        answersScript,
        'resolve_managed_answers && echo "resolved ${answers[CERTIFICATES]} ${answers[LISTEN_ADDRESS]}"',
      ].join("\n"),
    );
  const given = "answers[CERTIFICATES]=http-01; answers[LISTEN_ADDRESS]=192.168.1.10";

  it("accepts this host's LAN address with PRIVATE=no, as port forwarding from a router reaches it", async () => {
    const result = await resolve(given, {
      listening:
        "LISTEN 0 4096 127.0.0.53%lo:53 0.0.0.0:*\nLISTEN 0 128 192.168.1.10:22 0.0.0.0:*\n",
    });
    expect(result).toEqual({ code: 0, output: "resolved http-01 192.168.1.10\n" });
  });

  it("takes both from the record on a later run, and refuses another value for either", async () => {
    expect(await resolve("", {}, RECORDED)).toEqual({
      code: 0,
      output: "resolved http-01 192.168.1.10\n",
    });
    const moved = await resolve("answers[LISTEN_ADDRESS]=198.51.100.5", {}, RECORDED);
    expect(moved.code).toBe(1);
    expect(moved.output).toContain(
      "LISTEN_ADDRESS differs from what instance main was installed with (192.168.1.10)",
    );
    const other = await resolve("answers[CERTIFICATES]=dns-01", {}, RECORDED);
    expect(other.output).toContain(
      "CERTIFICATES differs from what instance main was installed with (http-01)",
    );
  });

  it("asks for CERTIFICATES rather than choosing one", async () => {
    const result = await resolve("answers[LISTEN_ADDRESS]=192.168.1.10");
    expect(result.code).toBe(1);
    expect(result.output).toContain("CERTIFICATES is required");
  });

  it.each([
    [
      "HTTP-01 in private mode",
      given,
      "yes",
      "CERTIFICATES=http-01 needs Let's Encrypt to reach this host on port 80, which private mode refuses",
    ],
    [
      "DNS-01 without its provider",
      "answers[CERTIFICATES]=dns-01; answers[LISTEN_ADDRESS]=192.168.1.10",
      "no",
      "DNS_PROVIDER is required",
    ],
    [
      "private-ca on a public path (S3b-4)",
      "answers[CERTIFICATES]=private-ca; answers[LISTEN_ADDRESS]=192.168.1.10",
      "no",
      "CERTIFICATES=private-ca is for private installations alone (PRIVATE=yes, ADR 0112 §3a)",
    ],
    [
      "a loopback address",
      "answers[CERTIFICATES]=http-01; answers[LISTEN_ADDRESS]=127.0.0.1",
      "no",
      "LISTEN_ADDRESS cannot be a loopback address (127.0.0.1)",
    ],
    [
      "another host's address",
      "answers[CERTIFICATES]=http-01; answers[LISTEN_ADDRESS]=192.168.1.99",
      "no",
      "LISTEN_ADDRESS, 192.168.1.99, is not one of this host's addresses",
    ],
    [
      "an address in a Docker network",
      "answers[CERTIFICATES]=http-01; answers[LISTEN_ADDRESS]=172.17.0.1",
      "no",
      "LISTEN_ADDRESS, 172.17.0.1, is in a Docker network (172.17.0.0/16)",
    ],
  ])("refuses %s", async (_, answers, privateMode, message) => {
    const result = await resolve(answers, {}, "", privateMode);
    expect(result.code).toBe(1);
    expect(result.output).toContain(message);
    expect(result.output).not.toContain("resolved");
  });

  it("refuses a public address in private mode (for the private-mode certificates to come)", async () => {
    const result = await withInstaller(
      [
        base(),
        "answers[PRIVATE]=yes; answers[LISTEN_ADDRESS]=198.51.100.5",
        `listen_address_problem "$(printf '%b' ${JSON.stringify(HOST)})" "$(printf '%b' ${JSON.stringify(NETWORKS)})"`,
      ].join("\n"),
    );
    expect(result.output).toBe(
      "PRIVATE=yes, but LISTEN_ADDRESS, 198.51.100.5, is a public address: with PRIVATE=yes it must be a private one",
    );
  });

  it.each([
    ["the address, port 80", "LISTEN 0 511 192.168.1.10:80 0.0.0.0:*\n", "192.168.1.10:80"],
    ["the address, port 443", "LISTEN 0 511 192.168.1.10:443 0.0.0.0:*\n", "192.168.1.10:443"],
    ["every IPv4 address", "LISTEN 0 511 0.0.0.0:80 0.0.0.0:*\n", "every address:80"],
    ["every address, IPv6 too", "LISTEN 0 511 [::]:443 [::]:*\n", "every address:443"],
    ["every address, as *", "LISTEN 0 511 *:80 *:*\n", "every address:80"],
  ])("refuses a first install when something already listens on %s", async (_, listening, taken) => {
    const result = await resolve(given, { listening });
    expect(result.code).toBe(1);
    expect(result.output).toContain(`something on this host already listens on ${taken}`);
  });

  it("checks the ports only at the first install: later, the routing service itself holds them", async () => {
    const result = await resolve(
      "",
      { listening: "LISTEN 0 4096 192.168.1.10:443 0.0.0.0:*\n" },
      RECORDED,
    );
    expect(result.code, result.output).toBe(0);
  });

  it("refuses a rootless Docker daemon, which would show every visitor as one address", async () => {
    const result = await resolve(given, { security: "rootless=yes userns=no" });
    expect(result.code).toBe(1);
    expect(result.output).toContain("PROXY=caddy is refused with a rootless Docker daemon");
  });

  it("is refused for every other PROXY", async () => {
    for (const key of ["CERTIFICATES=http-01", "LISTEN_ADDRESS=192.168.1.10"]) {
      const result = await withInstaller(
        [
          base(),
          stubs(),
          "answers[PROXY]=none; answers[ORIGINS]=same; answers[PRIVATE]=yes",
          "answers[HOSTNAME]=ekklesia.example.org; answers[STORAGE_HOSTNAME]=storage.example.org",
          `answers[${key.split("=")[0]}]=${key.split("=")[1]}`,
          "resolve_network_answers && echo resolved",
        ].join("\n"),
      );
      expect(result.code).toBe(1);
      expect(result.output).toContain(`${key.split("=")[0]} is only for PROXY=caddy`);
    }
  });

  it("claims the address under the root's lock: another installation's managed proxy or port 80/443 listener holds it", async () => {
    const claim = (other: string) =>
      withInstaller(
        [
          base(),
          'mkdir -p "$etc_root/other"',
          `printf 'id=x\\ninstance=other\\n' >"$etc_root/other/$MARKER_NAME"`,
          `printf '%b\\n' ${JSON.stringify(other)} >"$etc_root/other/network"`,
          "answers[PROXY]=caddy; answers[LISTEN_ADDRESS]=192.168.1.10",
          "refuse_used_listen_address && echo free",
        ].join("\n"),
      );
    for (const other of [
      "proxy=caddy\nlisten-address=192.168.1.10",
      "proxy=other\nproxy-listen=192.168.1.10:443",
    ]) {
      const result = await claim(other);
      expect(result.code).toBe(1);
      expect(result.output).toContain(
        "192.168.1.10 already serves ports 80 and 443 for other under",
      );
    }
    expect((await claim("proxy=other\nproxy-listen=192.168.1.10:9443")).output).toBe("free\n");
    expect((await claim("proxy=caddy\nlisten-address=192.168.1.11")).output).toBe("free\n");
  });

  it("refuses an address another installation holds before anything is made, as it refuses a host name", async () => {
    // install_run itself, every check before the claim passing, for an instance that does not exist yet.
    // Its checks passing, it would go on to verify the composition: here, where the run stops.
    const install = (address: string) =>
      withInstaller(
        [
          'etc_root="$WORK/etc"; state_root="$WORK/state"; instance=main; install_id=""; etc_directory="$etc_root/main"; state_directory="$state_root/main"',
          'mkdir -p "$etc_root/other"',
          `printf 'id=x\\ninstance=other\\n' >"$etc_root/other/$MARKER_NAME"`,
          `printf 'proxy=caddy\\nlisten-address=192.168.1.10\\n' >"$etc_root/other/network"`,
          'for name in preflight resolve_composition resolve_first_use resolve_backup_answers add_backup_overlay refuse_used_hostnames; do eval "$name() { :; }"; done',
          `resolve_network_answers() { answers[PROXY]=caddy; answers[LISTEN_ADDRESS]=${address}; }`,
          'verify_composition() { echo "past every check"; exit 7; }',
          "(install_run); status=$?",
          '[[ ! -e "$etc_directory" && ! -e "$state_directory" ]] || echo "something was made"',
          'exit "$status"',
        ].join("\n"),
      );
    const refused = await install("192.168.1.10");
    expect(refused.code, refused.output).toBe(1);
    expect(refused.output).toContain(
      "192.168.1.10 already serves ports 80 and 443 for other under",
    );
    expect(refused.output).not.toContain("past every check");
    expect(refused.output).not.toContain("something was made");
    const free = await install("192.168.1.11");
    expect(free.code, free.output).toBe(7);
    expect(free.output).toContain("past every check");
  });
});

// --- What it writes (ADR 0112 §2, §7) -------------------------------------------------------------------

const written = (fn: string) => withInstaller(`${base(RECORDED)}\n${managedAnswers}\n${fn}`);

describe("the routing service before publish: certificates without a site (challenge.json)", () => {
  it("answers only HTTP-01 challenges on port 80, has no listener on 443, and no administration endpoint", async () => {
    const result = await written("managed_challenge_content");
    expect(result.code, result.output).toBe(0);
    const config = JSON.parse(result.output);
    expect(config.admin).toEqual({ disabled: true, config: { persist: false } });
    const servers = config.apps.http.servers;
    expect(Object.keys(servers).sort()).toEqual(["challenge", "health"]);
    expect(servers.health.listen).toEqual(["127.0.0.1:2020"]);
    expect(servers.challenge).toEqual({
      listen: [":80"],
      routes: [{ handle: [{ handler: "static_response", abort: true }] }],
      automatic_https: { disable: true },
      protocols: ["h1"],
    });
    expect(JSON.stringify(config)).not.toContain("443");
    expect(config.apps.tls.certificates).toEqual({
      automate: ["ekklesia.example.org", "storage.example.org"],
    });
  });

  it("obtains them from the endpoint's CA alone, through HTTP-01, with no contact address", async () => {
    const config = JSON.parse((await written("managed_challenge_content")).output);
    expect(config.apps.tls.automation).toEqual({
      policies: [
        {
          subjects: ["ekklesia.example.org", "storage.example.org"],
          issuers: [
            { module: "acme", ca: LETS_ENCRYPT, challenges: { "tls-alpn": { disabled: true } } },
          ],
        },
      ],
    });
    expect(config.logging.logs["ekklesia-certificates"]).toEqual({
      writer: {
        output: "file",
        filename: "/data/ekklesia/certificate-events.log",
        roll_size_mb: 1,
        roll_keep: 3,
        roll_gzip: false,
      },
      encoder: { format: "json" },
      include: ["tls.obtain", "tls.renew"],
    });
  });
});

describe("the routing service once published (Caddyfile)", () => {
  it("serves the Caddyfile example's routes with the same issuer, HTTP/1.1 and HTTP/2 alone, trusting no forwarding header", async () => {
    const result = await written("managed_caddyfile_content");
    expect(result.code, result.output).toBe(0);
    const global = result.output.slice(
      result.output.indexOf("{\n"),
      result.output.indexOf("\n}\n") + 3,
    );
    const directives = global
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(directives).toEqual([
      "{",
      "admin off",
      "persist_config off",
      `cert_issuer acme ${LETS_ENCRYPT} {`,
      "disable_tlsalpn_challenge",
      "}",
      "servers {",
      "protocols h1 h2",
      "}",
      "log ekklesia-certificates {",
      "output file /data/ekklesia/certificate-events.log {",
      "roll_size 1MiB",
      "roll_keep 3",
      "roll_uncompressed",
      "}",
      "format json",
      "include tls.obtain tls.renew",
      "}",
      "}",
    ]);
    expect(result.output).not.toMatch(
      /trusted_proxies|client_ip_headers|auto_https|email|zerossl/u,
    );
    // The routes are the example's: one definition every path shares (ADR 0104 §12).
    const sites = await withInstaller(
      `${base(RECORDED)}\n${managedAnswers}\ncaddyfile_sites "$(routing_example)" api object-storage /etc/caddy/ekklesia-ca.crt`,
    );
    expect(result.output.endsWith(sites.output)).toBe(true);
    expect(sites.output).toContain("\nekklesia.example.org {\n");
    expect(sites.output).toContain("\nstorage.example.org {\n");
    expect(sites.output).not.toMatch(/^\t(bind|tls) /mu);
  });
});

describe("the overlay of PROXY=caddy", () => {
  it("publishes TCP 80 and 443 on LISTEN_ADDRESS alone, from a read-only routing service whose one writable volume is its ACME state", async () => {
    const result = await written("managed_content");
    expect(result.code, result.output).toBe(0);
    const overlay = parse(result.output) as {
      services: Record<string, Record<string, unknown>>;
      volumes: Record<string, Record<string, unknown>>;
      networks: Record<string, Record<string, unknown>>;
      "x-ekklesia-client-address": Record<string, string>;
    };
    const routing = overlay.services.routing ?? {};
    expect(routing.ports).toEqual([
      { target: 80, published: "80", host_ip: "192.168.1.10", protocol: "tcp" },
      { target: 443, published: "443", host_ip: "192.168.1.10", protocol: "tcp" },
    ]);
    expect(routing.read_only).toBe(true);
    expect(routing.tmpfs).toEqual(["/tmp", "/config"]);
    expect(routing.cap_drop).toEqual(["ALL"]);
    expect(routing.cap_add).toEqual(["NET_BIND_SERVICE"]);
    expect(routing.security_opt).toEqual(["no-new-privileges:true"]);
    expect(routing.volumes).toEqual([
      {
        type: "bind",
        source: expect.stringMatching(/\/etc\/main\/managed-proxy$/u),
        target: "/etc/caddy/managed",
        read_only: true,
        bind: { create_host_path: false },
      },
      expect.stringMatching(/\/etc\/main\/tls\/ca\.crt:\/etc\/caddy\/ekklesia-ca\.crt:ro$/u),
      "acme-data:/data",
    ]);
    expect(routing.networks).toEqual({ ingress: { ipv4_address: "10.249.221.254" }, public: {} });
    expect(routing.entrypoint).toEqual([
      "sh",
      "-c",
      // Published, the Caddyfile, or while an attended client-address check runs (ADR 0126) the same
      // with its one-time route added.
      "if [ -e /etc/caddy/managed/published ]; then if [ -e /etc/caddy/managed/client-check ]; then exec caddy run --config /etc/caddy/managed/client-check --adapter caddyfile; fi; exec caddy run --config /etc/caddy/managed/Caddyfile --adapter caddyfile; fi; exec caddy run --config /etc/caddy/managed/challenge.json",
    ]);
    expect(routing.image).toMatch(/^caddy:[^@]+@sha256:[0-9a-f]{64}$/u);
    // Only the routing service publishes; api and object storage join the internal ingress network.
    for (const [name, service] of Object.entries(overlay.services)) {
      if (name !== "routing") expect(service.ports, name).toBeUndefined();
    }
    expect(overlay.networks.ingress?.internal).toBe(true);
    expect(overlay.networks.public?.internal).toBeUndefined();
    expect(overlay.networks.public?.ipam).toEqual({ config: [{ subnet: "10.249.222.0/24" }] });
    expect(Object.keys(overlay.volumes)).toEqual(["acme-data"]);
    expect(overlay["x-ekklesia-client-address"]).toEqual({
      EKKLESIA_CLIENT_ADDRESS_MODE: "trusted-proxy",
      EKKLESIA_CLIENT_ADDRESS_HEADER: "x-forwarded-for",
      EKKLESIA_CLIENT_ADDRESS_TRUSTED_PROXIES: "10.249.221.254/32",
    });
  });

  it("is the same before and after publish: the marker, read when the routing service starts, is the only difference", async () => {
    const result = await written(
      `managed_content | digest_of; mkdir -p "$(managed_directory)"; echo published-at=x >"$(managed_published_file)"; managed_content | digest_of; inputs_managed | digest_of`,
    );
    const [before, after] = result.output.split("\n");
    expect(before).toMatch(/^sha256:/u);
    expect(after).toBe(before);
  });

  it("keeps the marker where no backup reaches, so a restored installation stays closed until its own publish (§7)", async () => {
    const result = await written(
      'managed_published_file; echo; printf "%s\\n" "${BACKUP_CONFIGURATION_DIRECTORIES[@]}" "${BACKUP_CONFIGURATION_FILES[@]}"',
    );
    const [marker = "", ...backedUp] = result.output.trim().split("\n");
    expect(marker).toMatch(/\/etc\/main\/managed-proxy\/published$/u);
    expect(backedUp).not.toContain("managed-proxy");
    expect(backedUp).not.toContain("managed-proxy.yaml");
  });

  it("leaves an in-place restore under way with the rest of the proxies' overlays, so nothing is published while it is isolated", async () => {
    const result = await written(
      'compose_args=(--file base.yaml --file "$(overlay_file caddy)" --file "$(overlay_file other)"); add_isolation_overlay() { compose_args+=(--file isolation.yaml); }; in_place_isolated_arguments; printf "%s\\n" "${compose_args[@]}"',
    );
    expect(result.output.trim().split("\n")).toEqual([
      "--file",
      "base.yaml",
      "--file",
      "isolation.yaml",
    ]);
  });
});

describe("the publication check's expected set (ADR 0112 §2, amending ADR 0104 §9)", () => {
  /** A `docker` stand-in: the project's containers, each `<service>|<bindings>`, in $WORK/containers. */
  const check = (containers: string[]) =>
    withInstaller(
      [
        base(RECORDED),
        managedAnswers,
        `printf '%s\\n' ${containers.map((line) => JSON.stringify(line)).join(" ")} >"$WORK/containers"`,
        "docker() {",
        '  case "$1" in',
        '  ps) if [[ "$*" == *com.docker.compose.project=* ]]; then awk \'{ print "id" NR }\' "$WORK/containers"; fi ;;',
        '  inspect) local n="${!#}"; n="${n#id}"; IFS="|" read -r service bindings < <(sed -n "${n}p" "$WORK/containers")',
        '    json="{}"; [[ -z "$bindings" ]] || json="{\\"x\\":[]}"',
        '    printf "/%s|bridge|%s|%s|%s|%s|%s\\n" "$service" "$json" "$json" "$service" "$bindings" "$bindings" ;;',
        "  esac",
        "}",
        "publication_problems; echo end",
      ].join("\n"),
    );

  it("accepts the routing service's two bindings on exactly LISTEN_ADDRESS, and nothing else", async () => {
    const result = await check([
      "routing|192.168.1.10:443/443/tcp 192.168.1.10:80/80/tcp ",
      "api|",
      "postgres|",
    ]);
    expect(result.output).toBe("end\n");
  });

  it.each([
    [
      "another port",
      "routing|192.168.1.10:443/443/tcp 192.168.1.10:80/80/tcp 192.168.1.10:8080/8080/tcp ",
    ],
    ["every address", "routing|:443/443/tcp :80/80/tcp "],
    ["another address", "routing|198.51.100.5:443/443/tcp 198.51.100.5:80/80/tcp "],
    ["443 alone", "routing|192.168.1.10:443/443/tcp "],
  ])("refuses the routing service publishing %s", async (_, line) => {
    const result = await check([line]);
    expect(result.output).toContain(
      "routing publishes something other than 192.168.1.10 TCP ports 80 and 443 alone",
    );
  });

  it("refuses any other service publishing a port", async () => {
    const result = await check([
      "routing|192.168.1.10:443/443/tcp 192.168.1.10:80/80/tcp ",
      "api|192.168.1.10:3000/3000/tcp ",
    ]);
    expect(result.output).toContain("api publishes a port");
  });
});

// --- The certificate events (ADR 0112 §6) ----------------------------------------------------------------

describe("the certificate events the routing service logs", () => {
  const events = [
    '{"level":"info","ts":1797300000.5,"logger":"tls.obtain","msg":"certificate obtained successfully","identifier":"ekklesia.example.org","issuer":"x"}',
    '{"level":"error","ts":1797300001.25,"logger":"tls.obtain","msg":"could not get certificate from issuer","identifier":"storage.example.org","issuer":"x","error":"HTTP 400 urn:ietf:params:acme:error:connection - 198.51.100.7: Connection refused; a secret-looking token=abc"}',
    '{"level":"error","ts":1797300002,"logger":"tls.obtain","msg":"will retry","identifier":"storage.example.org","attempt":1}',
    "not json at all",
    '{"level":"info","ts":1797300003,"logger":"tls.obtain","msg":"certificate obtained successfully","identifier":"evil;rm -rf /"}',
    '{"level":"info","ts":1797300004,"logger":"tls.renew","msg":"certificate renewed successfully","identifier":"ekklesia.example.org"}',
    '{"level":"error","ts":1797300005,"logger":"tls.renew","msg":"could not get certificate from issuer","identifier":"ekklesia.example.org","error":"HTTP 429 urn:ietf:params:acme:error:rateLimited - too many"}',
  ];
  const read = (fn: string) =>
    withInstaller(
      [
        base(RECORDED),
        managedAnswers,
        `printf '%s\\n' ${events.map((line) => JSON.stringify(line)).join(" ")} >"$WORK/events"`,
        "volume_exists() { return 0; }",
        'managed_volume_read() { cat "$WORK/events"; }',
        fn,
      ].join("\n"),
    );

  it("reads obtained, renewed and failed, each with a fixed reason, never the CA's message, and skips what is not one", async () => {
    const result = await read("managed_events");
    expect(result.output).toBe(
      [
        "1797300000.5 ekklesia.example.org obtained",
        "1797300001.25 storage.example.org failed connection",
        "1797300004 ekklesia.example.org renewed",
        "1797300005 ekklesia.example.org failed rate-limited",
        "",
      ].join("\n"),
    );
    expect((await read("managed_events 1797300003")).output).toBe(
      "1797300004 ekklesia.example.org renewed\n1797300005 ekklesia.example.org failed rate-limited\n",
    );
  });

  it("says each host name whose last attempt failed, in plain words, with nothing from the CA's answer", async () => {
    const result = await read('say_failures "  "');
    expect(result.output).toBe(
      [
        "  ekklesia.example.org: its last attempt failed: the CA's rate limit was reached; the routing service waits, and tries again.",
        "  storage.example.org: its last attempt failed: the CA could not connect to this host on port 80 for it: check that DNS sends the name to this host's public address, and that port 80 reaches 192.168.1.10.",
        "",
      ].join("\n"),
    );
    expect(result.output).not.toMatch(/198\.51\.100\.7|token|refused/u);
  });
});

// --- acme-check.mjs (ADR 0112 §2, §6) --------------------------------------------------------------------

async function openssl(...args: string[]): Promise<string> {
  return (await execFileAsync("openssl", args)).stdout;
}

interface Pki {
  directory: string;
  root: string;
  intermediate: string;
  leaf: string;
  leafKey: string;
  otherRoot: string;
}

/** A root, an intermediate (O=Test Issuing CA) and a 90-day leaf for exactly one name; and a stranger root. */
async function makePki(): Promise<Pki> {
  const directory = await temporary();
  const file = (name: string) => path.join(directory, name);
  const extensions = file("ext.cnf");
  await writeFile(
    extensions,
    [
      "[ca]",
      "basicConstraints = critical, CA:TRUE",
      "keyUsage = critical, keyCertSign, cRLSign",
      "[leaf]",
      "basicConstraints = critical, CA:FALSE",
      "subjectAltName = critical, DNS:ekklesia.example.org",
      "extendedKeyUsage = serverAuth",
      "",
    ].join("\n"),
  );
  for (const root of ["root", "other-root"]) {
    await openssl(
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-keyout",
      file(`${root}.key`),
      "-out",
      file(`${root}.crt`),
      "-days",
      "3650",
      "-subj",
      `/CN=Test ${root}`,
      "-addext",
      "basicConstraints=critical,CA:TRUE",
      "-addext",
      "keyUsage=critical,keyCertSign,cRLSign",
    );
  }
  await openssl(
    "req",
    "-new",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:P-256",
    "-nodes",
    "-keyout",
    file("intermediate.key"),
    "-out",
    file("intermediate.csr"),
    "-subj",
    "/O=Test Issuing CA/CN=Test Issuing CA 1",
  );
  await openssl(
    "x509",
    "-req",
    "-in",
    file("intermediate.csr"),
    "-CA",
    file("root.crt"),
    "-CAkey",
    file("root.key"),
    "-out",
    file("intermediate.crt"),
    "-days",
    "1825",
    "-extfile",
    extensions,
    "-extensions",
    "ca",
  );
  await openssl(
    "req",
    "-new",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:P-256",
    "-nodes",
    "-keyout",
    file("leaf.key"),
    "-out",
    file("leaf.csr"),
    "-subj",
    "/",
  );
  await openssl(
    "x509",
    "-req",
    "-in",
    file("leaf.csr"),
    "-CA",
    file("intermediate.crt"),
    "-CAkey",
    file("intermediate.key"),
    "-out",
    file("leaf.crt"),
    "-days",
    "90",
    "-extfile",
    extensions,
    "-extensions",
    "leaf",
  );
  return {
    directory,
    root: file("root.crt"),
    intermediate: file("intermediate.crt"),
    leaf: file("leaf.crt"),
    leafKey: file("leaf.key"),
    otherRoot: file("other-root.crt"),
  };
}

const DAY = 24 * 60 * 60 * 1000;

describe("acme-check.mjs", () => {
  let pki: Pki;
  let leaf: X509Certificate;
  let intermediate: X509Certificate;
  let root: X509Certificate;
  let issued: number;

  beforeAll(async () => {
    pki = await makePki();
    leaf = new X509Certificate(await readFile(pki.leaf));
    intermediate = new X509Certificate(await readFile(pki.intermediate));
    root = new X509Certificate(await readFile(pki.root));
    issued = Date.parse(leaf.validFrom);
  });

  it("judges dates by the certificate's own lifetime: a warning under a third, an error under 7 days, then expired", () => {
    const lifetime = 90 * DAY;
    const state = (at: number) => datesState(0, lifetime, at);
    expect(state(-1)).toBe("not-yet-valid");
    expect(state(59 * DAY)).toBe("valid");
    expect(state(61 * DAY)).toBe("warning");
    expect(state(lifetime - ERROR_WITHIN_MS + 1)).toBe("error");
    expect(state(lifetime)).toBe("expired");
    // At 45 days, a third is 15: still a warning before the error, never valid to the last week.
    expect(datesState(0, 45 * DAY, 31 * DAY)).toBe("warning");
    expect(datesState(0, 45 * DAY, 39 * DAY)).toBe("error");
  });

  it("errs 7 days before the end at every lifetime §6 names, and at the same share (7 in 45) of a shorter one", () => {
    for (const days of [90, 64, 45]) expect(errorWithin(days * DAY)).toBe(ERROR_WITHIN_MS);
    expect(errorWithin(6 * DAY)).toBeCloseTo((6 * DAY * 7) / 45);
    // Regression (#261's installer suite): Pebble's 150-second certificates were an error, so a
    // published installation's Doctor said NOT READY from the moment each one was issued, and a re-run
    // stopped at the doctor step. A fresh short-lived certificate is valid, then a warning, then an
    // error only near its end.
    const short = 150_000;
    expect(datesState(0, short, 1_000)).toBe("valid");
    expect(datesState(0, short, 110_000)).toBe("warning");
    expect(datesState(0, short, 130_000)).toBe("error");
    // A six-day certificate: valid when issued, an error in its last 22.4 hours.
    expect(datesState(0, 6 * DAY, DAY)).toBe("valid");
    expect(datesState(0, 6 * DAY, 5 * DAY + 2 * 60 * 60 * 1000)).toBe("error");
  });

  it("matches the issuer by one of its attributes, or by its prefix", () => {
    const issuer = "C=US\nO=Let's Encrypt\nCN=R11";
    expect(issuerMatches(issuer, "O=Let's Encrypt")).toBe(true);
    expect(issuerMatches(issuer, "CN=R1*")).toBe(true);
    expect(issuerMatches(issuer, "O=Let's")).toBe(false);
    expect(issuerMatches("O=Let's Encrypt Fake\nCN=R11", "O=Let's Encrypt")).toBe(false);
  });

  it("chains through the intermediate to the given roots only", () => {
    const now = issued + DAY;
    expect(chainsTo(leaf, [intermediate], [root], now)).toBe(true);
    expect(chainsTo(leaf, [], [root], now)).toBe(false);
    expect(chainsTo(leaf, [intermediate], [], now)).toBe(false);
    expect(certificates("not a certificate")).toEqual([]);
  });

  it("judges names, issuer and dates, an expired one reported as expired rather than as a broken chain", () => {
    const issuer = "O=Test Issuing CA";
    const iso = (time: string) => new Date(time).toISOString().replace(/\.\d{3}Z$/u, "Z");
    const dates = `${iso(leaf.validFrom)} ${iso(leaf.validTo)}`;
    expect(judge("ekklesia.example.org", leaf, true, issuer, issued + DAY)).toBe(
      `valid ekklesia.example.org ${dates}`,
    );
    expect(judge("ekklesia.example.org", leaf, true, issuer, issued + 70 * DAY)).toBe(
      `warning ekklesia.example.org ${dates}`,
    );
    expect(judge("ekklesia.example.org", leaf, true, issuer, issued + 85 * DAY)).toBe(
      `error ekklesia.example.org ${dates}`,
    );
    expect(judge("ekklesia.example.org", leaf, false, issuer, issued + 91 * DAY)).toBe(
      `expired ekklesia.example.org ${dates}`,
    );
    expect(judge("ekklesia.example.org", leaf, false, issuer, issued + DAY)).toBe(
      "failed ekklesia.example.org chain",
    );
    expect(judge("storage.example.org", leaf, true, issuer, issued + DAY)).toBe(
      "failed storage.example.org names",
    );
    expect(judge("ekklesia.example.org", leaf, true, "O=Let's Encrypt", issued + DAY)).toBe(
      "failed ekklesia.example.org issuer",
    );
    expect(judge("ekklesia.example.org", leaf, true, issuer, issued - DAY)).toBe(
      "failed ekklesia.example.org not-yet-valid",
    );
  });

  /** A checkout holding an endpoint whose test roots are the given file. */
  async function endpointWith(roots: string): Promise<string> {
    const checkout = await temporary();
    await mkdir(path.join(checkout, "deploy"));
    await cp(roots, path.join(checkout, "roots.pem"));
    const file = path.join(checkout, "deploy", "acme-endpoint.conf");
    await writeFile(
      file,
      "directory=https://192.0.2.5:14000/dir\nissuer=O=Test Issuing CA\npublic-roots=roots.pem\n",
    );
    return file;
  }

  const run = async (...args: string[]) => {
    try {
      const { stdout } = await execFileAsync(process.execPath, [checkScript, ...args]);
      return { code: 0, output: stdout };
    } catch (error) {
      const failure = error as { code?: number; stdout?: string };
      return { code: failure.code ?? 1, output: failure.stdout ?? "" };
    }
  };

  it("reads each host name's stored chain, and exits 0 only when every one is valid or warned of", async () => {
    const stored = await temporary();
    await writeFile(
      path.join(stored, "ekklesia.example.org.crt"),
      `${await readFile(pki.leaf, "utf8")}${await readFile(pki.intermediate, "utf8")}`,
    );
    await writeFile(path.join(stored, "storage.example.org.crt"), "garbage\n");
    const trusted = await endpointWith(pki.root);
    const one = await run(trusted, "stored", stored, "ekklesia.example.org");
    expect(one.code).toBe(0);
    expect(one.output).toMatch(/^valid ekklesia\.example\.org \S+Z \S+Z\n$/u);
    const all = await run(
      trusted,
      "stored",
      stored,
      "ekklesia.example.org",
      "storage.example.org",
      "missing.example.org",
    );
    expect(all.code).toBe(1);
    expect(all.output.split("\n").slice(1)).toEqual([
      "failed storage.example.org unreadable",
      "failed missing.example.org missing",
      "",
    ]);
    const stranger = await run(
      await endpointWith(pki.otherRoot),
      "stored",
      stored,
      "ekklesia.example.org",
    );
    expect(stranger).toEqual({ code: 1, output: "failed ekklesia.example.org chain\n" });
    // Production's endpoint: public roots, Let's Encrypt's issuer.
    const production = await run(endpointFile, "stored", stored, "ekklesia.example.org");
    expect(production).toEqual({ code: 1, output: "failed ekklesia.example.org issuer\n" });
  });

  it("checks what the listener presents for each name, verified by the handshake", async () => {
    const chain = `${await readFile(pki.leaf, "utf8")}${await readFile(pki.intermediate, "utf8")}`;
    const server = createServer({ cert: chain, key: await readFile(pki.leafKey) }, (socket) =>
      socket.end(),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = String((server.address() as { port: number }).port);
    try {
      const served = await run(
        await endpointWith(pki.root),
        "served",
        "127.0.0.1",
        port,
        "ekklesia.example.org",
      );
      expect(served.code).toBe(0);
      expect(served.output).toMatch(/^valid ekklesia\.example\.org /u);
      const untrusted = await run(
        await endpointWith(pki.otherRoot),
        "served",
        "127.0.0.1",
        port,
        "ekklesia.example.org",
      );
      expect(untrusted).toEqual({ code: 1, output: "failed ekklesia.example.org chain\n" });
    } finally {
      server.close();
    }
    const refused = await run(
      await endpointWith(pki.root),
      "served",
      "127.0.0.1",
      port,
      "ekklesia.example.org",
    );
    expect(refused).toEqual({ code: 1, output: "failed ekklesia.example.org refused\n" });
  });

  it("refuses what it was not made for: a usage error, a host name that is not one, an endpoint it cannot read", async () => {
    expect((await run(endpointFile, "stored", "/tmp")).code).toBe(2);
    expect((await run(endpointFile, "stored", "/tmp", "../etc/passwd")).code).toBe(2);
    expect((await run(endpointFile, "served", "localhost", "443", "a.example.org")).code).toBe(2);
    const missing = await run("/nonexistent/acme-endpoint.conf", "stored", "/tmp", "a.example.org");
    expect(missing).toEqual({
      code: 2,
      output: "failed the ACME endpoint file could not be read\n",
    });
  });
});

// --- Renewal failures, as they occur, and the report (ADR 0112 §6; slice S3b-2b) --------------------

describe("the hourly task and the report's managed proxy section", () => {
  // managed_events' own lines, oldest first, as the stub replays them from $WORK/events.
  const run = (events: string[], fn: string, lines = "") =>
    withInstaller(
      [
        base(RECORDED),
        managedAnswers,
        `printf '%b' ${JSON.stringify(events.map((line) => `${line}\n`).join(""))} >"$WORK/events"`,
        `printf '%b' ${JSON.stringify(lines)} >"$WORK/lines"`,
        "volume_exists() { return 0; }",
        'managed_events() { awk -v since="${1:-0}" \'$1 + 0 > since + 0\' "$WORK/events"; }',
        'managed_check_lines() { cat "$WORK/lines"; }',
        // The report itself is proved in core (managed-proxy-check.test.ts); here, that it is written.
        'write_certificates_report() { echo "report written" >>"$WORK/reports"; }',
        "say() { printf '%s\\n' \"$*\"; }",
        fn,
      ].join("\n"),
    );
  const VALID = [
    "valid ekklesia.example.org 2026-12-01T00:00:00Z 2027-03-01T00:00:00Z",
    "valid storage.example.org 2026-12-01T00:00:00Z 2027-03-01T00:00:00Z",
    "",
  ].join("\n");
  const state =
    'cat "$state_directory/managed-proxy/failures"; echo "cursor $(managed_events_value cursor)"';

  it("keeps each host name's newest failure until it is obtained or renewed, from a cursor, the same when read again", async () => {
    const events = [
      "1797300000.5 ekklesia.example.org obtained",
      "1797300001.25 storage.example.org failed connection",
      "1797300004 ekklesia.example.org renewed",
      "1797300005 ekklesia.example.org failed rate-limited",
    ];
    const once = await run(events, `managed_record_events; ${state}`);
    expect(once.code, once.output).toBe(0);
    expect(once.output).toBe(
      [
        "ekklesia.example.org rate-limited 2026-12-15T02:00:05Z",
        "storage.example.org connection 2026-12-15T02:00:01Z",
        "cursor 1797300005",
        "",
      ].join("\n"),
    );
    const twice = await run(events, `managed_record_events; managed_record_events; ${state}`);
    expect(twice.output).toBe(once.output);
    const healed = await run(
      [...events, "1797300100 storage.example.org obtained"],
      `managed_record_events; ${state}`,
    );
    expect(healed.output).toBe(
      "ekklesia.example.org rate-limited 2026-12-15T02:00:05Z\ncursor 1797300100\n",
    );
  });

  it("reports each failure once, when it occurs, and needs nobody for valid certificates", async () => {
    const events = ["1797300001 storage.example.org failed unauthorized"];
    const first = await run(
      events,
      'maintenance_public_certificates; echo "problems=$public_certificate_problems"; maintenance_public_certificates; echo "problems=$public_certificate_problems"',
      VALID,
    );
    expect(first.code, first.output).toBe(0);
    const [before, after] = first.output.split("problems=1\n");
    expect(before).toContain(
      "storage.example.org: an attempt at 2026-12-15T02:00:01Z to obtain or renew its certificate failed: the CA reached a server for the name that did not give this installation's answer",
    );
    expect(before).toContain("Public certificates need the operator");
    // The same failure, read again an hour later, is not reported twice.
    expect(after).not.toContain("an attempt at");
    expect(after).toContain("problems=0");
    expect(after).toContain("Public certificates: nothing needs the operator.");
    // A later attempt that fails is a new failure.
    const again = await run(
      events,
      'maintenance_public_certificates >/dev/null; printf "%s\\n" "1797303601 storage.example.org failed unauthorized" >>"$WORK/events"; maintenance_public_certificates; echo "problems=$public_certificate_problems"',
      VALID,
    );
    expect(again.output).toContain("storage.example.org: an attempt at 2026-12-15T03:00:01Z");
    expect(again.output).not.toContain("an attempt at 2026-12-15T02:00:01Z");
    expect(again.output).toContain("problems=1");
  });

  it("reports a failure that a success followed before the hour, and every failure of one host name, even when status read them first", async () => {
    const events = [
      "1797300001 storage.example.org failed connection",
      "1797300002 ekklesia.example.org failed dns",
      "1797300003 ekklesia.example.org failed rate-limited",
      "1797300004 storage.example.org obtained",
    ];
    const hourly = 'maintenance_public_certificates; echo "problems=$public_certificate_problems"';
    // In one batch, read by the hourly task itself; and read by status (a record) before it.
    for (const before of ["", "managed_record_events; "]) {
      const result = await run(events, `${before}${hourly}; ${state}; ${hourly}`, VALID);
      expect(result.code, result.output).toBe(0);
      const [first = "", second = ""] = result.output.split(/^problems=1\n/mu);
      for (const reported of [
        "storage.example.org: an attempt at 2026-12-15T02:00:01Z to obtain or renew its certificate failed: the CA could not connect",
        "ekklesia.example.org: an attempt at 2026-12-15T02:00:02Z to obtain or renew its certificate failed: the CA could not look the name up in DNS",
        "ekklesia.example.org: an attempt at 2026-12-15T02:00:03Z to obtain or renew its certificate failed: the CA's rate limit was reached",
      ]) {
        expect(first, before).toContain(reported);
      }
      // The current problem is another thing: storage's certificate was obtained since.
      expect(second, before).toMatch(
        /^ekklesia\.example\.org rate-limited 2026-12-15T02:00:03Z\ncursor 1797300004\n/u,
      );
      // Reported once: the next hour has nothing to say of them.
      expect(second, before).not.toContain("an attempt at");
      expect(second, before).toContain("problems=0");
    }
  });

  it("keeps at most the newest unreported failures, and says how many earlier ones it let go", async () => {
    const events = Array.from(
      { length: 1003 },
      (_, index) => `${1797300000 + index} storage.example.org failed connection`,
    );
    const result = await run(
      events,
      [
        "managed_record_events; managed_unreported | wc -l; managed_unreported | head -n 1",
        'hour="$(maintenance_public_certificates)"; grep -c "an attempt at" <<<"$hour"; grep "earlier failed" <<<"$hour"',
        "maintenance_public_certificates >/dev/null; managed_unreported | wc -l; managed_events_value dropped; echo",
      ].join("\n"),
      VALID,
    );
    expect(result.code, result.output).toBe(0);
    const lines = result.output.split("\n").map((line) => line.trim());
    expect(lines.slice(0, 5)).toEqual([
      "1000",
      "1797300003 storage.example.org connection",
      "1000",
      "ekklesia-install: 3 earlier failed attempts are not listed: more than 1000 came before this report.",
      // Reported: nothing is left, and nothing is counted as let go.
      "0",
    ]);
    expect(lines[5]).toBe("0");
  });

  it("needs someone for a certificate under 7 days or expired, and once published for one not served; a warning needs nobody", async () => {
    const cases: [string, string, number][] = [
      ["warning ekklesia.example.org 2026-09-01T00:00:00Z 2026-12-30T00:00:00Z", "", 0],
      ["error ekklesia.example.org 2026-09-20T00:00:00Z 2026-12-19T00:00:00Z", "", 1],
      ["expired ekklesia.example.org 2026-09-01T00:00:00Z 2026-12-01T00:00:00Z", "", 1],
      ["failed ekklesia.example.org missing", "", 0],
      ["failed ekklesia.example.org missing", "published", 1],
      ["failed ekklesia.example.org names", "", 1],
    ];
    for (const [line, published, problems] of cases) {
      const result = await run(
        [],
        `${published ? 'mkdir -p "$(managed_directory)"; echo published-at=x >"$(managed_published_file)"; ' : ""}maintenance_public_certificates >/dev/null; echo "problems=$public_certificate_problems"`,
        `${line}\n`,
      );
      expect(result.output, line).toContain(`problems=${problems}`);
    }
  });

  it("runs once an hour from maintenance due, its outcome kept for status", async () => {
    const result = await run(
      [],
      [
        'maintenance_record() { printf \'%s=%s\\n\' "$1" "$2" >>"$WORK/maintenance"; }',
        'marker_get() { awk -F= -v key="$2" \'$1 == key { value = $2 } END { print value }\' "$WORK/maintenance" 2>/dev/null; }',
        "maintenance_failed=0",
        "maintenance_public_certificates_hourly >/dev/null",
        "maintenance_public_certificates_hourly >/dev/null",
        'cat "$WORK/maintenance"; cat "$WORK/reports"',
      ].join("\n"),
      VALID,
    );
    expect(result.code, result.output).toBe(0);
    const recorded = result.output.split("\n").filter((line) => line.startsWith("public-"));
    expect(recorded).toHaveLength(3);
    expect(recorded[0]).toMatch(/^public-certificates-hour=\d{4}-\d{2}-\d{2}T\d{2}$/u);
    expect(recorded[2]).toMatch(/^public-certificates-result=\d{4}-\d{2}-\d{2}T\d{2} ok$/u);
    expect(result.output.match(/report written/gu)).toHaveLength(1);
  });

  it("is in the report only for the managed proxy, after the certificates and before the remote proxy's", async () => {
    const result = await withInstaller(
      [
        base(RECORDED),
        managedAnswers,
        'backup_section() { printf \'{"destination":"not-configured"}\'; }',
        'tls_directory() { printf "%s/none" "$WORK"; }',
        "remote_report_section() { printf '{\"x\":1}'; }",
        'mkdir -p "$(managed_state_directory)"',
        `printf '%s' '{"inspectedAt":"2026-12-15T12:00:00Z","phase":"published","clientAddresses":"unverified","sites":[]}' >"$(managed_section_file)"`,
        'report_content "{\\"format\\":\\"r\\",\\"version\\":1}"; echo',
        "sed -i 's/^proxy=caddy$/proxy=other/' \"$etc_directory/network\"",
        'report_content "{\\"format\\":\\"r\\",\\"version\\":1}"',
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    const [managed, other] = result.output.split("\n");
    expect(Object.keys(JSON.parse(managed ?? ""))).toEqual([
      "format",
      "version",
      "backups",
      "managedProxy",
      "remoteProxy",
    ]);
    expect(Object.keys(JSON.parse(other ?? ""))).toEqual([
      "format",
      "version",
      "backups",
      "remoteProxy",
    ]);
  });
});

describe("acme_check_run, from the installer", () => {
  it("stages the stored certificates where the daemon sees the same path, beside the configuration, and removes them", async () => {
    const result = await written(
      [
        "volume_exists() { return 0; }",
        'managed_stored_certificates() { printf "chain" >"$1/ekklesia.example.org.crt"; }',
        'docker() { local a; for a in "$@"; do [[ "$a" != *:/check/certificates:ro ]] || { echo "${a%%:*}"; ls "${a%%:*}"; }; done; }',
        "acme_check_run stored ekklesia.example.org",
        'ls -A "$etc_root"',
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    const [staged = "", listed, ...rest] = result.output.trim().split("\n");
    expect(staged).toMatch(/\/etc\/\.main\.acme-check\.[A-Za-z0-9]{8}$/u);
    expect(listed).toBe("ekklesia.example.org.crt");
    // Gone afterwards: only the instance's own directory is left.
    expect(rest).toEqual(["main"]);
  });
});

// --- Waits by the clock, and what status reads (the independent review of b642fcb) -------------------

describe("the managed proxy's waits, measured by the clock", () => {
  // A docker command that takes <seconds> and answers nothing, as a stalled or slow daemon would.
  const slowDocker = (seconds: number) =>
    [
      'mkdir -p "$WORK/bin"',
      `printf '#!/bin/sh\\nexec sleep ${seconds}\\n' >"$WORK/bin/docker"`,
      'chmod 755 "$WORK/bin/docker"; PATH="$WORK/bin:$PATH"',
      'managed_stored_certificates() { printf "chain" >"$1/ekklesia.example.org.crt"; }',
    ].join("\n");
  const timed = (call: string) =>
    `start=$SECONDS; ${call} || echo NOT-ISSUED; echo "elapsed=$((SECONDS - start))"`;
  const elapsed = (output: string) => Number(/elapsed=(\d+)/u.exec(output)?.[1]);

  it("ends the advertised wait on time when a probe stalls: the probe is cut off at the time left", async () => {
    const result = await written([slowDocker(60), timed("managed_wait_issued 3")].join("\n"));
    expect(result.output).toContain("NOT-ISSUED");
    expect(elapsed(result.output)).toBeGreaterThanOrEqual(2);
    expect(elapsed(result.output)).toBeLessThanOrEqual(5);
    // Nothing is left of the staged copy.
    expect(result.output).not.toContain("acme-check.");
  });

  it("counts the probes' own time, not only its sleeps", async () => {
    // Each probe takes 1 second. Counting sleeps alone, a 4-second wait would take 7.
    const result = await written([slowDocker(1), timed("managed_wait_issued 4")].join("\n"));
    expect(result.output).toContain("NOT-ISSUED");
    expect(elapsed(result.output)).toBeLessThanOrEqual(4);
  });

  it("reports a listener check that never finishes as unverified, for each host name, never storage's result", async () => {
    const result = await written(
      [slowDocker(60), timed('lines="$(managed_served_lines 2)"'), 'printf "%s\\n" "$lines"'].join(
        "\n",
      ),
    );
    expect(result.output).toContain("failed ekklesia.example.org unverified");
    expect(result.output).toContain("failed storage.example.org unverified");
    expect(elapsed(result.output)).toBeLessThanOrEqual(4);
  });

  // The publish step's failure, after its wait: the routing service's attempts are read with a short
  // bound of their own, and the run ends with its reason whether Docker stalls or cannot be reached.
  for (const [what, docker] of [
    ["stalls", "exec sleep 60"],
    ["cannot be reached", "exit 1"],
  ] as const) {
    it(`ends publish's failed wait on time, with its reason, when the diagnostic's storage ${what}`, async () => {
      const started = Date.now();
      const result = await written(
        [
          'mkdir -p "$WORK/bin"',
          `printf '#!/bin/sh\\n${docker}\\n' >"$WORK/bin/docker"`,
          'chmod 755 "$WORK/bin/docker"; PATH="$WORK/bin:$PATH"',
          // The wait itself is bounded (above); here it has just ended without the certificates.
          "managed_wait_issued() { printf 'valid ekklesia.example.org 2026-12-01T00:00:00Z 2027-03-01T00:00:00Z\\nfailed storage.example.org missing\\n'; return 1; }",
          "act_managed_publish",
        ].join("\n"),
      );
      const seconds = (Date.now() - started) / 1000;
      expect(result.code, result.output).toBe(1);
      expect(result.output).toContain("storage.example.org: no certificate yet");
      expect(result.output).toContain(
        "not every host name has its certificate yet, so nothing was opened",
      );
      expect(result.output).not.toContain("its last attempt failed");
      expect(seconds).toBeLessThan(25);
    });
  }
});

// --- Every check complete for exactly the configured host names (the independent review of 44f4b9a) ---

describe("a certificate check counts only when it is complete for every host name", () => {
  const valid = (host: string) => `valid ${host} 2026-12-01T00:00:00Z 2027-03-01T00:00:00Z`;
  // acme-check.mjs's raw output, as given, and its exit status.
  const raw = (lines: string[], status = 0) =>
    `acme_check_run() { printf '%s\\n' ${lines.map((line) => `'${line}'`).join(" ")}; return ${status}; }`;
  const both = ["ekklesia.example.org", "storage.example.org"];

  for (const mode of ["stored", "served"] as const) {
    const call =
      mode === "stored"
        ? `acme_check stored ${both.join(" ")}`
        : `acme_check served 192.168.1.10 443 ${both.join(" ")}`;
    const judged = mode === "stored" ? "managed_issued" : "managed_served";

    it(`${mode}: a name the check left out is unverified, and the check does not count`, async () => {
      // Interrupted after its first line: its exit status alone would have said nothing was wrong.
      const result = await written(
        [
          raw([valid("ekklesia.example.org")]),
          `lines="$(${call})" && echo EXIT-0 || echo "EXIT-$?"`,
          'printf "%s\\n" "$lines"',
          `${judged} "$lines" && echo COUNTED || echo NOT-COUNTED`,
        ].join("\n"),
      );
      expect(result.code, result.output).toBe(0);
      expect(result.output).toContain(valid("ekklesia.example.org"));
      expect(result.output).toContain("failed storage.example.org unverified");
      expect(result.output).toContain("EXIT-1");
      expect(result.output).toContain("NOT-COUNTED");
    });

    it(`${mode}: nothing at all, a name twice, a malformed line or another name never counts for a name`, async () => {
      for (const lines of [
        [],
        [valid("ekklesia.example.org"), valid("storage.example.org"), valid("storage.example.org")],
        [valid("ekklesia.example.org"), "valid storage.example.org soon later"],
        [valid("ekklesia.example.org"), "failed storage.example.org because"],
        [valid("ekklesia.example.org"), `${valid("storage.example.org")} extra`],
        [valid("ekklesia.example.org"), valid("other.example.org")],
      ]) {
        const result = await written(
          [
            raw(lines),
            `lines="$(${call})" || true`,
            'printf "%s\\n" "$lines"',
            `${judged} "$lines" && echo COUNTED || echo NOT-COUNTED`,
          ].join("\n"),
        );
        expect(result.code, result.output).toBe(0);
        expect(result.output, lines.join(" | ")).toContain("failed storage.example.org unverified");
        expect(result.output).toContain("NOT-COUNTED");
        expect(result.output).not.toContain("other.example.org");
      }
    });

    it(`${mode}: a complete result counts, in the host names' order`, async () => {
      const result = await written(
        [
          raw([valid("storage.example.org"), valid("ekklesia.example.org")]),
          `lines="$(${call})" && echo EXIT-0`,
          'printf "%s\\n" "$lines"',
          `${judged} "$lines" && echo COUNTED || echo NOT-COUNTED`,
        ].join("\n"),
      );
      expect(result.output).toContain("EXIT-0");
      expect(result.output).toContain(
        `${valid("ekklesia.example.org")}\n${valid("storage.example.org")}\nCOUNTED`,
      );
    });
  }

  it("says an unverified name in plain words, in every report", async () => {
    const result = await written(
      [
        raw([valid("ekklesia.example.org")]),
        'say_certificates "  " "$(acme_check stored ekklesia.example.org storage.example.org)"',
      ].join("\n"),
    );
    expect(result.output).toContain(
      "storage.example.org: NOT verified: the check did not finish for it",
    );
  });

  it("waits on for the certificates while the check is incomplete", async () => {
    const result = await written(
      [
        raw([valid("ekklesia.example.org")]),
        'start=$SECONDS; managed_wait_issued 3 || echo NOT-ISSUED; echo "elapsed=$((SECONDS - start))"',
      ].join("\n"),
    );
    expect(result.output).toContain("NOT-ISSUED");
    expect(result.output).toContain("failed storage.example.org unverified");
  });
});

describe("status of the managed proxy", () => {
  const checks = [
    'acme_check() { printf "%s\\n" "$1" >>"$WORK/modes"; case "$1" in',
    "  stored) printf 'valid ekklesia.example.org 2026-12-01T00:00:00Z 2027-03-01T00:00:00Z\\nvalid storage.example.org 2026-12-01T00:00:00Z 2027-03-01T00:00:00Z\\n' ;;",
    "  served) printf 'failed ekklesia.example.org names\\nvalid storage.example.org 2026-12-01T00:00:00Z 2027-03-01T00:00:00Z\\n' ;;",
    "esac; }",
    "managed_last_failures() { :; }",
  ].join("\n");

  it("reads the certificates from storage before publish", async () => {
    const result = await written(
      [checks, "status_managed", 'echo "modes: $(paste -sd " " "$WORK/modes")"'].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("closed until publish");
    expect(result.output).toContain("ekklesia.example.org: valid until 2027-03-01T00:00:00Z");
    expect(result.output).toContain("modes: stored");
  });

  it("once published, reads them through the listener and reports its failure, never the stored file instead", async () => {
    const result = await written(
      [
        checks,
        'mkdir -p "$(managed_directory)"; printf "published-at=2026-12-15T00:00:00Z\\n" >"$(managed_published_file)"',
        "status_managed",
        'echo "modes: $(paste -sd " " "$WORK/modes")"',
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("published since 2026-12-15T00:00:00Z");
    expect(result.output).toContain(
      "ekklesia.example.org: its certificate names something other than exactly this host name",
    );
    expect(result.output).not.toContain("ekklesia.example.org: valid until");
    expect(result.output).toContain("storage.example.org: valid until 2027-03-01T00:00:00Z");
    expect(result.output).toContain("modes: served");
  });
});
