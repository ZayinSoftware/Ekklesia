import { type ChildProcess, execFile, spawn } from "node:child_process";
import { createHash, randomBytes, X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { createServer as createTlsServer } from "node:tls";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  clientList,
  handshake,
  hexSerial,
  RemoteCheckError,
  seenConnections,
} from "../deploy/scripts/remote-check.mjs";
import {
  assertRemoteConfig,
  CLIENT_CA_FILE,
  PINS_FOLDER,
  RemoteConfigError,
  remoteConfig,
} from "../deploy/scripts/remote-config.mjs";
import { repositoryRoot } from "./release-test-support.ts";

// A proxy on another machine (ADR 0104 §13, as ADR 0114 amends it; slice S3a part 2c): the listener's
// generated configuration and the properties every configuration it runs must hold, the installer's
// checks of what it accepted, the client CA's issuance, and the exposure gate (2b's lease-enforcer.sh,
// `--gated`, with remote-guard.sh) measured against ADR 0104 §13's 3-second bound in every failure
// scenario it names, with the production timings. The whole listener, in the pinned Caddy, is proved by
// scripts/test-installer.sh.

const scripts = path.join(repositoryRoot, "deploy", "scripts");
const execFileAsync = promisify(execFile);
const CLOSE_BOUND_MS = 3_000;
const CLIENTS = ["198.51.100.7", "203.0.113.20"];

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function temporary(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-remote-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition: () => Promise<boolean> | boolean, ms: number): Promise<number> {
  const started = performance.now();
  while (!(await condition())) {
    if (performance.now() - started > ms) throw new Error(`not within ${ms} ms`);
    await sleep(25);
  }
  return performance.now() - started;
}

// --- The configuration (remote-config.mjs) -------------------------------------------------------------

/** The installer's split-origin sites, as the pinned Caddy (2.11.4) adapts them for port 9443: what
 * remote_adapted hands the generator. */
const adapted = JSON.parse(
  readFileSync(
    path.join(repositoryRoot, "tests/fixtures/routing-remote/adapted-split.json"),
    "utf8",
  ),
) as Record<string, unknown>;
const HOSTS = ["dashboard.example.org", "ekklesia.example.org", "storage.example.org"];

type Policy = {
  match: { sni?: string[]; remote_ip?: { ranges: string[] } };
  client_authentication: { mode: string; ca: { pem_files: string[] }; verifiers: unknown[] };
};
type Adapted = {
  apps: {
    http: { servers: Record<string, { routes: { match: unknown }[] }> };
    tls: { certificates: { load_files: unknown[] } };
  };
};

type Server = {
  listen: string[];
  protocols: string[];
  routes: { match?: unknown; handle?: { handler: string; abort?: boolean }[] }[];
  tls_connection_policies: Policy[];
  trusted_proxies: unknown;
  trusted_proxies_strict: number;
  client_ip_headers: string[];
  logs?: unknown;
};
type Config = {
  admin: unknown;
  logging?: unknown;
  apps: {
    http: { grace_period: string; servers: Record<string, Server> };
    tls: Record<string, unknown>;
  };
};

function generated(mode: "open" | "verify" | "check", clients = CLIENTS): Config {
  return remoteConfig(structuredClone(adapted), { mode, port: 9443, clients }) as Config;
}

function server(config: Config): Server {
  const servers = Object.values(config.apps.http.servers);
  expect(servers).toHaveLength(1);
  return servers[0] as Server;
}

describe("the listener's configuration (ADR 0114 §1)", () => {
  it("refuses an unlisted peer at the handshake in every policy, and requires a pinned client certificate", () => {
    for (const mode of ["open", "verify", "check"] as const) {
      const config = generated(mode);
      const { tls_connection_policies: policies } = server(config);
      // Exactly one policy: the adapter's catch-all, which has no client authentication, is never kept.
      expect(policies, mode).toEqual([
        {
          match: { sni: HOSTS, remote_ip: { ranges: CLIENTS } },
          certificate_selection: { any_tag: ["routing"] },
          client_authentication: {
            ca: { provider: "file", pem_files: [CLIENT_CA_FILE] },
            verifiers: [
              {
                verifier: "leaf",
                leaf_certs_loaders: [{ loader: "folder", folders: [PINS_FOLDER] }],
              },
            ],
            mode: "require_and_verify",
          },
        },
      ]);
      expect(JSON.stringify(config), mode).not.toContain('"tls_connection_policies":[{}');
    }
  });

  it("aborts an unlisted peer in the first route, ahead of every site, as defense in depth", () => {
    for (const mode of ["open", "verify", "check"] as const) {
      const [first, ...rest] = server(generated(mode)).routes;
      expect(first, mode).toEqual({
        match: [{ not: [{ remote_ip: { ranges: CLIENTS } }] }],
        handle: [{ handler: "static_response", abort: true }],
        terminal: true,
      });
      expect(rest.length, mode).toBeGreaterThan(0);
    }
    const adaptedRoutes = (
      Object.values(
        (adapted as { apps: { http: { servers: Record<string, Server> } } }).apps.http.servers,
      )[0] as Server
    ).routes;
    expect(server(generated("open")).routes.slice(1)).toEqual(adaptedRoutes);
  });

  it("answers one fixed route in verify mode, naming the peer it saw and the certificate, and logs it", () => {
    const config = generated("verify");
    const routes = server(config).routes;
    expect(routes).toHaveLength(2);
    expect(JSON.stringify(routes[1])).toContain(
      "peer {http.request.remote.host}\\ncertificate sha256:{http.request.tls.client.fingerprint}\\n",
    );
    // The peer the connection came from: never a forwarded header.
    expect(JSON.stringify(routes[1])).not.toMatch(/client_ip|X-Forwarded-For/u);
    expect(server(config).logs).toEqual({ default_logger_name: "verify" });
    expect(JSON.stringify(config.logging)).toContain('"include":["http.log.access.verify"]');
    expect(generated("open").logging).toBeUndefined();
  });

  it("trusts X-Forwarded-For from the listed peers alone, strictly, on HTTP/1.1 and HTTP/2", () => {
    const config = generated("open");
    expect(server(config)).toMatchObject({
      listen: [":9443"],
      protocols: ["h1", "h2"],
      trusted_proxies: { source: "static", ranges: ["198.51.100.7/32", "203.0.113.20/32"] },
      trusted_proxies_strict: 1,
      client_ip_headers: ["X-Forwarded-For"],
    });
    expect(config.admin).toEqual({ disabled: true, config: { persist: false } });
    expect(config.apps.http.grace_period).toBe("1s");
    expect(config.apps.tls).toEqual({
      certificates: {
        load_files: [
          {
            certificate: "/etc/caddy/routing/routing.crt",
            key: "/etc/caddy/routing/routing.key",
            tags: ["routing"],
          },
        ],
      },
      session_tickets: { disabled: true },
    });
    expect(JSON.stringify(config)).not.toMatch(/h3|acme|"automatic_https":\{"disable":false/u);
  });

  it("names the client list once each, sorted, whatever order it was given in", () => {
    const config = generated("open", ["203.0.113.20", "198.51.100.7", "203.0.113.20"]);
    expect(JSON.stringify(server(config).tls_connection_policies)).toContain(
      '"ranges":["198.51.100.7","203.0.113.20"]',
    );
  });

  it.each([
    ["no client", { clients: [] }, "at least one client address"],
    ["an IPv6 client", { clients: ["2001:db8::7"] }, "IPv4"],
    ["a network instead of an address", { clients: ["198.51.100.0/24"] }, "IPv4"],
    ["an octet with a leading zero", { clients: ["198.51.100.07"] }, "IPv4"],
    ["another mode", { mode: "debug" }, "the mode must be one of"],
    ["no port", { port: 0 }, "the port must be a TCP port"],
    ["a port other than the adapted one", { port: 8443 }, "must listen on :8443 alone"],
  ])("refuses %s", (_what, override, message) => {
    expect(() =>
      remoteConfig(structuredClone(adapted), {
        mode: "open",
        port: 9443,
        clients: CLIENTS,
        ...override,
      }),
    ).toThrow(message);
  });

  it("refuses an adapted input that is not the routing service's sites", () => {
    const mutate = (change: (copy: Adapted) => void) => {
      const copy = structuredClone(adapted) as unknown as Adapted;
      change(copy);
      return () => remoteConfig(copy, { mode: "open", port: 9443, clients: CLIENTS });
    };
    expect(
      mutate((copy) => {
        copy.apps.http.servers.srv1 = copy.apps.http.servers.srv0 as never;
      }),
    ).toThrow(RemoteConfigError);
    expect(
      mutate((copy) => {
        (copy.apps.http.servers.srv0?.routes[0] ?? { match: null }).match = [{ path: ["/"] }];
      }),
    ).toThrow("every site route must match its host names alone");
    expect(
      mutate((copy) => {
        (copy.apps.http.servers.srv0?.routes[0] ?? { match: null }).match = [];
      }),
    ).toThrow("every site route must match its host names");
    expect(
      mutate((copy) => {
        copy.apps.tls.certificates.load_files.push(copy.apps.tls.certificates.load_files[0]);
      }),
    ).toThrow("exactly one certificate");
    expect(
      mutate((copy) => {
        (copy.apps.http.servers.srv0 ?? { routes: [] }).routes = [];
      }),
    ).toThrow("no route");
  });

  it("refuses to pass any configuration that lacks one of ADR 0114 §1's properties", () => {
    const first = (config: Config): Policy => server(config).tls_connection_policies[0] as Policy;
    const cases: [string, (config: Config) => void, string][] = [
      [
        "a catch-all policy beside the generated one",
        (config) => {
          server(config).tls_connection_policies.push({} as Policy);
        },
        "every TLS connection policy matches the client addresses",
      ],
      [
        "a policy without the peer addresses",
        (config) => {
          delete first(config).match.remote_ip;
        },
        "matches the client addresses",
      ],
      [
        "a policy with a wider address list",
        (config) => {
          first(config).match.remote_ip?.ranges.push("0.0.0.0/0");
        },
        "matches the client addresses",
      ],
      [
        "a policy that only requests a certificate",
        (config) => {
          first(config).client_authentication.mode = "request";
        },
        "requires a client certificate",
      ],
      [
        "a policy that trusts another CA as well",
        (config) => {
          first(config).client_authentication.ca.pem_files.push(
            "/etc/ssl/certs/ca-certificates.crt",
          );
        },
        "trusts the client CA alone",
      ],
      [
        "a policy without exact pins",
        (config) => {
          first(config).client_authentication.verifiers = [];
        },
        "pins exact leaves",
      ],
      [
        "the abort route moved after the sites",
        (config) => {
          const routes = server(config).routes;
          routes.push(routes.shift() as never);
        },
        "the first route aborts an unlisted peer",
      ],
      [
        "X-Forwarded-For trusted from anyone",
        (config) => {
          server(config).trusted_proxies = { source: "static", ranges: ["0.0.0.0/0"] };
        },
        "X-Forwarded-For is trusted from the client addresses alone",
      ],
      [
        "HTTP/3",
        (config) => {
          server(config).protocols.push("h3");
        },
        "HTTP/1.1 and HTTP/2 only",
      ],
      [
        "an administration endpoint",
        (config) => {
          config.admin = { listen: "localhost:2019" };
        },
        "no administration endpoint",
      ],
      [
        "TLS session tickets",
        (config) => {
          delete config.apps.tls.session_tickets;
        },
        "no TLS session tickets",
      ],
    ];
    for (const [what, change, message] of cases) {
      const config = generated("open");
      expect(() => assertRemoteConfig(config, CLIENTS), "unchanged").not.toThrow();
      change(config);
      expect(() => assertRemoteConfig(config, CLIENTS), what).toThrow(message);
    }
  });

  it("is what the command line prints, and refuses what is not JSON with a fixed message", async () => {
    const run = (args: string[], input: string) =>
      new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
        const child = spawn(process.execPath, [path.join(scripts, "remote-config.mjs"), ...args]);
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => {
          stdout += chunk;
        });
        child.stderr.on("data", (chunk) => {
          stderr += chunk;
        });
        child.on("exit", (code) => resolve({ code, stdout, stderr }));
        child.stdin.end(input);
      });
    const printed = await run(["open", "9443", CLIENTS.join(",")], JSON.stringify(adapted));
    expect(printed.code).toBe(0);
    expect(JSON.parse(printed.stdout)).toEqual(generated("open"));
    const garbage = await run(["open", "9443", CLIENTS.join(",")], "{ not json");
    expect(garbage).toMatchObject({
      code: 65,
      stdout: "",
      stderr: "remote-config: the adapted configuration is not JSON\n",
    });
    expect((await run(["open", "port", "x"], "{}")).code).toBe(64);
  });
});

// --- What verify mode accepted (remote-check.mjs) -------------------------------------------------------

describe("the attended check's evidence: the verify listener's own access log (ADR 0114 §3)", () => {
  const access = (remoteIp: string, serial: string, name: string, extra: object = {}) =>
    JSON.stringify({
      level: "info",
      logger: "http.log.access.verify",
      msg: "handled request",
      request: {
        remote_ip: remoteIp,
        client_ip: "192.0.2.99",
        headers: { "X-Forwarded-For": ["192.0.2.99"] },
        tls: { client_common_name: name, client_serial: serial },
      },
      ...extra,
    });

  it("lists each distinct peer and certificate by the connection's own address, never a forwarded one", () => {
    const serial = "340282366920938463463374607431768211455";
    const { seen, unlisted } = seenConnections(
      [
        access("198.51.100.7", serial, "edge1"),
        access("198.51.100.7", serial, "edge1"),
        access("198.51.100.7", "4660", "verify"),
        "not json",
        JSON.stringify({ logger: "http.log.error", request: { remote_ip: "192.0.2.1" } }),
        "",
      ],
      CLIENTS,
    );
    expect(seen).toEqual([
      { address: "198.51.100.7", serial: "ffffffffffffffffffffffffffffffff", name: "edge1" },
      { address: "198.51.100.7", serial: "1234", name: "verify" },
    ]);
    expect(unlisted).toEqual([]);
  });

  it("names every accepted peer that is not in the list: the check fails on it", () => {
    const { unlisted } = seenConnections(
      [
        access("192.0.2.44", "1", "edge1"),
        access("2001:db8::1", "1", "edge1"),
        access("198.51.100.7", "1", "edge1"),
      ],
      CLIENTS,
    );
    expect(unlisted).toEqual(["192.0.2.44", "an address that is not IPv4"]);
  });

  it("prints no name it cannot trust, and serials as openssl prints them", () => {
    expect(hexSerial("255")).toBe("ff");
    expect(hexSerial("0x10")).toBe("unknown");
    expect(hexSerial(undefined)).toBe("unknown");
    const { seen } = seenConnections([access("198.51.100.7", "16", "edge 1; rm -rf /")], CLIENTS);
    expect(seen).toEqual([{ address: "198.51.100.7", serial: "10", name: "unnamed" }]);
  });

  it("reads client lists of IPv4 addresses alone", () => {
    expect(clientList("203.0.113.20,198.51.100.7")).toEqual(CLIENTS);
    for (const bad of ["", "198.51.100.7,", "198.51.100.0/24", "::1", "localhost"]) {
      expect(() => clientList(bad), bad).toThrow(RemoteCheckError);
    }
  });

  it("exits 65 on an unlisted peer, and prints addresses and serials only", async () => {
    const { stdout, code } = await new Promise<{ stdout: string; code: number | null }>(
      (resolve) => {
        const child = spawn(process.execPath, [
          path.join(scripts, "remote-check.mjs"),
          "seen",
          CLIENTS.join(","),
        ]);
        let out = "";
        child.stdout.on("data", (chunk) => {
          out += chunk;
        });
        child.on("exit", (exit) => resolve({ stdout: out, code: exit }));
        child.stdin.end(
          `${access("198.51.100.7", "10", "edge1")}\n${access("192.0.2.44", "10", "edge1")}\n`,
        );
      },
    );
    expect(code).toBe(65);
    expect(stdout).toBe("198.51.100.7 a edge1\n192.0.2.44 a edge1\nunlisted 192.0.2.44\n");
  });
});

// --- The client CA (client-certificate.sh) -----------------------------------------------------------

const certificateScript = path.join(scripts, "client-certificate.sh");

async function certificates(...args: string[]) {
  try {
    const { stdout, stderr } = await execFileAsync("sh", [certificateScript, ...args]);
    return { code: 0, stdout, stderr };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failure.code ?? 1, stdout: failure.stdout ?? "", stderr: failure.stderr ?? "" };
  }
}

async function openssl(...args: string[]): Promise<string> {
  return (await execFileAsync("openssl", args)).stdout;
}

describe("the client CA and what it issues (ADR 0104 §13, 'The client CA', 'Issuance')", () => {
  it("makes the CA once, its key root-only, and never over what is there", async () => {
    const directory = path.join(await temporary(), "client-ca");
    await mkdir(directory, { mode: 0o700 });
    expect((await certificates("ca", directory, "main")).code).toBe(0);
    expect((await stat(path.join(directory, "ca.key"))).mode & 0o777).toBe(0o600);
    const ca = new X509Certificate(await readFile(path.join(directory, "ca.crt")));
    expect(ca.subject).toBe("O=main\nCN=remote proxy client CA");
    expect(ca.ca).toBe(true);
    const text = await openssl("x509", "-noout", "-text", "-in", path.join(directory, "ca.crt"));
    expect(text).toContain("pathlen:0");
    expect(text).toContain("prime256v1");
    const key = await readFile(path.join(directory, "ca.key"));
    expect((await certificates("ca", directory, "main")).code).toBe(0);
    expect(await readFile(path.join(directory, "ca.key"))).toEqual(key);
    // Half a CA is never completed over: it stops.
    await rm(path.join(directory, "ca.crt"));
    const half = await certificates("ca", directory, "main");
    expect(half.code).toBe(66);
    expect(await readFile(path.join(directory, "ca.key"))).toEqual(key);
  });

  it("makes the CA for the longest instance name INSTANCE allows, within a name's 64 characters", async () => {
    // Regression: the instance once went in the common name too, which a CI run's 52-character
    // instance pushed past X.509's 64, and the install stopped at the client CA.
    const instance = `a${"b".repeat(52)}c`;
    expect(instance).toHaveLength(54);
    const directory = path.join(await temporary(), "client-ca");
    await mkdir(directory, { mode: 0o700 });
    expect((await certificates("ca", directory, instance)).code).toBe(0);
    const ca = new X509Certificate(await readFile(path.join(directory, "ca.crt")));
    expect(ca.subject).toBe(`O=${instance}\nCN=remote proxy client CA`);
  });

  it("issues for client authentication alone, under the installer's name, whatever the request asks", async () => {
    const work = await temporary();
    const ca = path.join(work, "ca");
    await mkdir(ca, { mode: 0o700 });
    await certificates("ca", ca, "main");
    await openssl(
      "genpkey",
      "-algorithm",
      "RSA",
      "-pkeyopt",
      "rsa_keygen_bits:3072",
      "-out",
      path.join(work, "rsa.key"),
    );
    await openssl(
      "req",
      "-new",
      "-key",
      path.join(work, "rsa.key"),
      "-subj",
      "/CN=admin.example.org/O=Somebody Else",
      "-addext",
      "subjectAltName=DNS:ekklesia.example.org",
      "-addext",
      "basicConstraints=critical,CA:TRUE",
      "-out",
      path.join(work, "rsa.csr"),
    );
    const issued = await certificates(
      "issue",
      ca,
      "edge1",
      "60",
      path.join(work, "rsa.csr"),
      path.join(work, "edge1.crt"),
    );
    expect(issued.code, issued.stderr).toBe(0);
    const certificate = new X509Certificate(await readFile(path.join(work, "edge1.crt")));
    expect(certificate.subject).toBe("CN=edge1");
    expect(certificate.ca).toBe(false);
    expect(certificate.subjectAltName).toBeUndefined();
    expect(certificate.keyUsage).toEqual(["1.3.6.1.5.5.7.3.2"]);
    expect(
      certificate.checkIssued(new X509Certificate(await readFile(path.join(ca, "ca.crt")))),
    ).toBe(true);
    const lifetime = Date.parse(certificate.validTo) - Date.parse(certificate.validFrom);
    expect(lifetime).toBeGreaterThanOrEqual(60 * 60_000);
    expect(lifetime).toBeLessThanOrEqual(62 * 60_000);
    // describe: what the pin list records.
    const described = await certificates("describe", path.join(work, "edge1.crt"));
    const [serial, fingerprint, start, end] = described.stdout.trim().split(" ");
    expect(serial).toBe(certificate.serialNumber.toLowerCase().replace(/^0+/u, ""));
    expect(fingerprint).toBe(certificate.fingerprint256.replaceAll(":", "").toLowerCase());
    expect(start).toBe(new Date(certificate.validFrom).toISOString().replace(".000Z", "Z"));
    expect(end).toBe(new Date(certificate.validTo).toISOString().replace(".000Z", "Z"));
    // Every serial is random, and positive.
    const second = await certificates(
      "issue",
      ca,
      "edge1",
      "60",
      path.join(work, "rsa.csr"),
      path.join(work, "edge1b.crt"),
    );
    expect(second.code).toBe(0);
    const again = new X509Certificate(await readFile(path.join(work, "edge1b.crt")));
    expect(again.serialNumber).not.toBe(certificate.serialNumber);
    expect(again.serialNumber.length).toBeGreaterThanOrEqual(30);
  });

  it("makes an EC P-256 key itself with `-`, root-only, and prints neither key nor certificate", async () => {
    const work = await temporary();
    const ca = path.join(work, "ca");
    await mkdir(ca, { mode: 0o700 });
    await certificates("ca", ca, "main");
    const issued = await certificates(
      "issue",
      ca,
      "edge2",
      "10",
      "-",
      path.join(work, "edge2.crt"),
      path.join(work, "edge2.key"),
    );
    expect(issued.code, issued.stderr).toBe(0);
    expect(issued.stdout + issued.stderr).not.toMatch(/BEGIN/u);
    expect((await stat(path.join(work, "edge2.key"))).mode & 0o777).toBe(0o600);
    expect(await openssl("pkey", "-in", path.join(work, "edge2.key"), "-noout", "-text")).toContain(
      "prime256v1",
    );
  });

  it.each([
    ["RSA of 2048 bits", ["genpkey", "-algorithm", "RSA", "-pkeyopt", "rsa_keygen_bits:2048"]],
    ["Ed25519", ["genpkey", "-algorithm", "ED25519"]],
    ["EC P-384", ["genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-384"]],
  ])("refuses a request whose key is %s", async (_what, generate) => {
    const work = await temporary();
    const ca = path.join(work, "ca");
    await mkdir(ca, { mode: 0o700 });
    await certificates("ca", ca, "main");
    await openssl(...generate, "-out", path.join(work, "weak.key"));
    await openssl(
      "req",
      "-new",
      "-key",
      path.join(work, "weak.key"),
      "-subj",
      "/CN=edge",
      "-out",
      path.join(work, "weak.csr"),
    );
    const refused = await certificates(
      "issue",
      ca,
      "edge3",
      "60",
      path.join(work, "weak.csr"),
      path.join(work, "edge3.crt"),
    );
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).not.toMatch(/BEGIN|\/tmp\//u);
    await expect(stat(path.join(work, "edge3.crt"))).rejects.toThrow();
  });

  it("refuses a request that is not one, or too large, without printing it", async () => {
    const work = await temporary();
    const ca = path.join(work, "ca");
    await mkdir(ca, { mode: 0o700 });
    await certificates("ca", ca, "main");
    await writeFile(
      path.join(work, "garbage.csr"),
      "-----BEGIN CERTIFICATE REQUEST-----\nsecret-ish\n",
    );
    await writeFile(path.join(work, "large.csr"), "x".repeat(20_000));
    for (const file of ["garbage.csr", "large.csr", "missing.csr"]) {
      const refused = await certificates(
        "issue",
        ca,
        "edge4",
        "60",
        path.join(work, file),
        path.join(work, "edge4.crt"),
      );
      expect(refused.code, file).not.toBe(0);
      expect(refused.stderr, file).not.toContain("secret-ish");
    }
  });
});

describe("the readiness handshake (remote-check.mjs handshake)", () => {
  it("tells an accepted client from one refused after the TLS 1.3 handshake, and a closed port from both", async () => {
    const work = await temporary();
    const ca = path.join(work, "ca");
    await mkdir(ca, { mode: 0o700 });
    await certificates("ca", ca, "main");
    await certificates(
      "issue",
      ca,
      "edge1",
      "10",
      "-",
      path.join(work, "edge1.crt"),
      path.join(work, "edge1.key"),
    );
    // Another CA's certificate, under the same name.
    const other = path.join(work, "other");
    await mkdir(other, { mode: 0o700 });
    await certificates("ca", other, "other");
    await certificates(
      "issue",
      other,
      "edge1",
      "10",
      "-",
      path.join(work, "x.crt"),
      path.join(work, "x.key"),
    );
    // The server: a self-signed certificate for the host name, client certificates from the CA only.
    await openssl(
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:P-256",
      "-nodes",
      "-subj",
      "/CN=ekklesia.example.org",
      "-addext",
      "subjectAltName=DNS:ekklesia.example.org",
      "-days",
      "1",
      "-keyout",
      path.join(work, "server.key"),
      "-out",
      path.join(work, "server.crt"),
    );
    const tlsServer = createTlsServer(
      {
        cert: await readFile(path.join(work, "server.crt")),
        key: await readFile(path.join(work, "server.key")),
        ca: await readFile(path.join(ca, "ca.crt")),
        requestCert: true,
        rejectUnauthorized: true,
        minVersion: "TLSv1.3",
      },
      (socket) => socket.end("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n"),
    );
    const sockets = new Set<net.Socket>();
    tlsServer.on("connection", (socket: net.Socket) => sockets.add(socket));
    tlsServer.on("tlsClientError", () => {});
    await new Promise<void>((resolve) => tlsServer.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => {
      for (const socket of sockets) socket.destroy();
      tlsServer.close();
    });
    const { port } = tlsServer.address() as net.AddressInfo;
    const base = {
      address: "127.0.0.1",
      port,
      servername: "ekklesia.example.org",
      ca: await readFile(path.join(work, "server.crt")),
      timeoutMs: 5_000,
    };
    expect(
      await handshake({
        ...base,
        cert: await readFile(path.join(work, "edge1.crt")),
        key: await readFile(path.join(work, "edge1.key")),
      }),
    ).toBe("accepted");
    expect(
      await handshake({
        ...base,
        cert: await readFile(path.join(work, "x.crt")),
        key: await readFile(path.join(work, "x.key")),
      }),
    ).toBe("refused");
    expect(await handshake(base)).toBe("refused");
    const closed = await new Promise<number>((resolve) => {
      const probe = net.createServer().listen(0, "127.0.0.1", () => {
        const { port: free } = probe.address() as net.AddressInfo;
        probe.close(() => resolve(free));
      });
    });
    expect(await handshake({ ...base, port: closed })).toBe("nothing");
  });
});

// --- The exposure gate: lease-enforcer.sh --gated, with remote-guard.sh -----------------------------------

const enforcer = path.join(scripts, "lease-enforcer.sh");
const guardScript = path.join(scripts, "remote-guard.sh");

/** The guard's digest, computed independently: sha256sum's lines for every regular file, sorted
 * bytewise by relative path, then their SHA-256. */
async function sourceDigest(directory: string): Promise<string> {
  const files: string[] = [];
  const walk = async (relative: string) => {
    for (const entry of await readdir(path.join(directory, relative), { withFileTypes: true })) {
      const name = relative === "." ? `./${entry.name}` : `${relative}/${entry.name}`;
      if (entry.isDirectory()) await walk(name);
      else if (entry.isFile()) files.push(name);
    }
  };
  await walk(".");
  files.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  let listing = "";
  for (const file of files) {
    const hash = createHash("sha256")
      .update(await readFile(path.join(directory, file)))
      .digest("hex");
    listing += `${hash}  ${file}\n`;
  }
  return `sha256:${createHash("sha256").update(listing).digest("hex")}`;
}

async function freePort(): Promise<number> {
  return new Promise<number>((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

/**
 * Each stand-in listener's own token, by port. A port chosen by freePort() is free only when it is
 * chosen: once a listener has ended, another process on this machine (a parallel test file's server)
 * can be given the same port. So a listener is shown to accept only when it answers with its own token.
 */
const listenerTokens = new Map<number, string>();

function connectable(port: number): Promise<boolean> {
  const token = listenerTokens.get(port);
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    let received = "";
    const done = (accepted: boolean) => {
      socket.destroy();
      resolve(accepted);
    };
    socket.once("connect", () => {
      if (token === undefined) done(true);
    });
    socket.on("data", (chunk) => {
      received += chunk;
      if (token !== undefined && received.includes(token)) done(true);
    });
    socket.setTimeout(2_000, () => done(false));
    socket.once("error", () => done(false));
    socket.once("close", () => done(false));
  });
}

/** An established connection, and when it ended. */
async function establish(port: number): Promise<{ ended: Promise<number> }> {
  const token = listenerTokens.get(port);
  const socket = net.connect({ host: "127.0.0.1", port });
  let received = "";
  // Read throughout, so the connection's end is seen the moment it comes.
  socket.on("data", (chunk) => {
    received += chunk;
  });
  await new Promise<void>((resolve, reject) => {
    // Established with the stand-in itself: its token, when it has one.
    if (token === undefined) socket.once("connect", () => resolve());
    else
      socket.on("data", () => {
        if (received.includes(token)) resolve();
      });
    socket.once("error", reject);
    socket.once("close", () => reject(new Error("the connection ended before it was established")));
  });
  socket.on("error", () => {});
  cleanups.push(() => {
    socket.destroy();
  });
  return {
    ended: new Promise<number>((resolve) => socket.once("close", () => resolve(performance.now()))),
  };
}

async function uptime(): Promise<number> {
  return Math.round(Number((await readFile("/proc/uptime", "utf8")).split(" ")[0]) * 100);
}

async function leaseValue(run: string): Promise<number | undefined> {
  const text = await readFile(path.join(run, "lease"), "utf8").catch(() => "");
  return text === "" ? undefined : Math.round(Number(text.trim()) * 100);
}

async function childrenOf(pid: number): Promise<number[]> {
  const text = await readFile(`/proc/${pid}/task/${pid}/children`, "utf8").catch(() => "");
  return text.trim() === "" ? [] : text.trim().split(/\s+/u).map(Number);
}

/** A process's state letter (R, S, Z, ...), or "" once it is gone. */
async function processState(pid: number): Promise<string> {
  const stat = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => "");
  return /^\d+ \(.*\) ([A-Za-z]) /su.exec(stat)?.[1] ?? "";
}

async function commandLine(pid: number): Promise<string> {
  return (await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "")).replaceAll("\0", " ");
}

interface Gated {
  child: ChildProcess;
  exited: Promise<{ code: number | null; at: number }>;
  run: string;
  gate: string;
  source: string;
  port: number;
  digest: string;
  output: () => string;
  guard: () => Promise<number>;
  open: () => Promise<void>;
}

/** The container's processes, outside a container: the enforcer as the listener's parent, the guard as
 * its child, the listener a process that accepts and holds connections. With the production bounds. */
async function gated(options: { guard?: string } = {}): Promise<Gated> {
  const directory = await temporary();
  const run = path.join(directory, "run");
  const gate = path.join(directory, "gate");
  const source = path.join(directory, "source");
  await mkdir(run, { mode: 0o700 });
  await mkdir(gate);
  await mkdir(path.join(source, "pins"), { recursive: true });
  await writeFile(path.join(source, "caddy.json"), JSON.stringify(generated("open")));
  await writeFile(path.join(source, "client-ca.crt"), "-----BEGIN CERTIFICATE-----\nca\n");
  await writeFile(
    path.join(source, "pins", "edge1-4a.pem"),
    "-----BEGIN CERTIFICATE-----\nedge1\n",
  );
  await writeFile(path.join(gate, "state"), "closed\n");
  const digest = await sourceDigest(source);
  const port = await freePort();
  const token = randomBytes(16).toString("hex");
  listenerTokens.set(port, token);
  cleanups.push(() => {
    listenerTokens.delete(port);
  });
  const listener = `const net = require("node:net"); const held = []; net.createServer((s) => { held.push(s); s.on("error", () => {}); s.write("${token}\\n"); }).listen(${port}, "127.0.0.1");`;
  let output = "";
  const child = spawn(
    "sh",
    [
      enforcer,
      "--gated",
      path.join(run, "lease"),
      "200",
      options.guard ?? guardScript,
      process.execPath,
      "-e",
      listener,
    ],
    {
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        EKKLESIA_REMOTE_RUN: run,
        EKKLESIA_REMOTE_GATE: gate,
        EKKLESIA_REMOTE_SOURCE: source,
      },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );
  child.stdout?.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr?.on("data", (chunk) => {
    output += chunk;
  });
  const exited = new Promise<{ code: number | null; at: number }>((resolve) =>
    child.on("exit", (code) => resolve({ code, at: performance.now() })),
  );
  cleanups.push(() => {
    // The whole group: the enforcer, the guard, its evaluations and the listener.
    try {
      process.kill(-(child.pid as number), "SIGCONT");
      process.kill(-(child.pid as number), "SIGKILL");
    } catch {}
  });
  const guard = async () => {
    for (const pid of await childrenOf(child.pid as number)) {
      if ((await commandLine(pid)).includes("remote-guard.sh")) return pid;
    }
    throw new Error("no guard");
  };
  const open = async () => {
    await writeFile(path.join(gate, "state.next"), `open ${digest}\n`);
    await rename(path.join(gate, "state.next"), path.join(gate, "state"));
    const took = await until(() => connectable(port), 10_000);
    console.log(`remote gate: open ${Math.round(took)} ms after the record said so`);
  };
  return {
    child,
    exited,
    run,
    gate,
    source,
    port,
    digest,
    output: () => output,
    guard,
    open,
  };
}

/** A stalled mount's record: `fifo` is a FIFO, and every read of it is answered `open <digest>`, the
 * answer that would allow, but only a second after that read began, however late it comes (#194). The
 * writer opens the FIFO first, which waits for a reader, and only then waits its second. A writer that
 * waited first and then opened would answer at once a read arriving after its wait. The short pause
 * before it opens again lets the reader see the end of the answer. */
function stalledRecord(fifo: string, digest: string): ChildProcess {
  const writer = spawn(
    "sh",
    [
      "-c",
      `while :; do { sleep 1; printf 'open %s\\n' "$1"; } >"$2"; sleep 0.2; done`,
      "writer",
      digest,
      fifo,
    ],
    { stdio: "ignore", detached: true },
  );
  cleanups.push(() => {
    try {
      process.kill(-(writer.pid as number), "SIGKILL");
    } catch {}
  });
  return writer;
}

/** Until nothing accepts on the port: the moment it stopped, from `since`. */
async function closedWithin(port: number, since: number, what: string): Promise<number> {
  await until(async () => !(await connectable(port)), 10_000);
  const took = performance.now() - since;
  console.log(`remote gate: ${what}: nothing accepts ${Math.round(took)} ms later`);
  return took;
}

describe("the exposure gate (ADR 0104 §13): the listener runs only on a fresh lease, from the record's configuration", () => {
  it("never starts the listener while the record says closed", async () => {
    const container = await gated();
    await sleep(3_500);
    expect(await connectable(container.port)).toBe(false);
    expect(await leaseValue(container.run)).toBeUndefined();
    expect(container.output()).toContain("closed (closed)");
  });

  it("never starts it for a record naming another configuration, or a damaged record", async () => {
    const container = await gated();
    for (const record of [`open sha256:${"0".repeat(64)}`, "open", `opened ${container.digest}`]) {
      await writeFile(path.join(container.gate, "state"), `${record}\n`);
      await sleep(2_500);
      expect(await connectable(container.port), record).toBe(false);
      expect(await leaseValue(container.run), record).toBeUndefined();
    }
    // Something beside the configuration's own files: refused by its shape, whatever the digest.
    await writeFile(path.join(container.source, "extra"), "x");
    await writeFile(
      path.join(container.gate, "state"),
      `open ${await sourceDigest(container.source)}\n`,
    );
    await sleep(2_500);
    expect(await connectable(container.port)).toBe(false);
    expect(container.output()).toContain("closed (shape)");
  });

  it("never starts the listener without a fresh lease written after it started, whatever asks", async () => {
    // A guard that asks for the listener, with a lease from before the enforcer started (within the
    // bound, by age) and then none: a new container never inherits a lease.
    const directory = await temporary();
    const fake = path.join(directory, "fake-guard.sh");
    await writeFile(
      fake,
      [
        "read -r now _ </proc/uptime; whole=${now%.*}; part=${now#*.}",
        'printf "%s.%s\\n" "$((whole - 1))" "$part" >"$EKKLESIA_REMOTE_RUN/lease"',
        ': >"$EKKLESIA_REMOTE_RUN/start"',
        "sleep 60",
      ].join("\n"),
    );
    const container = await gated({ guard: fake });
    await sleep(3_500);
    expect(await connectable(container.port)).toBe(false);
  });

  it("opens from a copy of exactly the record's configuration, and keeps it open on a fresh lease", async () => {
    const container = await gated();
    await container.open();
    expect(await sourceDigest(path.join(container.run, "active"))).toBe(container.digest);
    expect((await readFile(path.join(container.run, "active.digest"), "utf8")).trim()).toBe(
      container.digest,
    );
    await sleep(3_000);
    expect(await connectable(container.port)).toBe(true);
    // The lease names the moment an evaluation began: never ahead of now, never older than the bound.
    const now = await uptime();
    const lease = (await leaseValue(container.run)) ?? 0;
    expect(lease).toBeLessThanOrEqual(now);
    expect(now - lease).toBeLessThanOrEqual(200);
  });

  it(`ends the listener, and every established connection, within ${CLOSE_BOUND_MS} ms of closed`, async () => {
    const container = await gated();
    await container.open();
    const connection = await establish(container.port);
    await writeFile(path.join(container.gate, "state.next"), "closed\n");
    await rename(path.join(container.gate, "state.next"), path.join(container.gate, "state"));
    const written = performance.now();
    const ended = (await connection.ended) - written;
    console.log(
      `remote gate: closed: the established connection ended ${Math.round(ended)} ms later`,
    );
    expect(ended).toBeLessThanOrEqual(CLOSE_BOUND_MS);
    expect(await closedWithin(container.port, written, "closed")).toBeLessThanOrEqual(
      CLOSE_BOUND_MS,
    );
  });

  it(`ends it within ${CLOSE_BOUND_MS} ms when the configuration on disk is no longer the record's`, async () => {
    const container = await gated();
    await container.open();
    const connection = await establish(container.port);
    await appendFile(path.join(container.source, "pins", "edge1-4a.pem"), "changed\n");
    const changed = performance.now();
    expect((await connection.ended) - changed).toBeLessThanOrEqual(CLOSE_BOUND_MS);
    expect(await closedWithin(container.port, changed, "a changed pin")).toBeLessThanOrEqual(
      CLOSE_BOUND_MS,
    );
  });

  it(`ends it within ${CLOSE_BOUND_MS} ms when the guard hangs (SIGSTOP)`, async () => {
    const container = await gated();
    await container.open();
    const connection = await establish(container.port);
    const guard = await container.guard();
    process.kill(guard, "SIGSTOP");
    const stopped = performance.now();
    const ended = (await connection.ended) - stopped;
    console.log(
      `remote gate: hung guard: the established connection ended ${Math.round(ended)} ms later`,
    );
    expect(ended).toBeLessThanOrEqual(CLOSE_BOUND_MS);
    expect(await closedWithin(container.port, stopped, "hung guard")).toBeLessThanOrEqual(
      CLOSE_BOUND_MS,
    );
    // And it stays down: nothing starts it again while the lease is stale.
    await sleep(2_000);
    expect(await connectable(container.port)).toBe(false);
    expect(container.output()).toContain("the guard's lease is more than its bound stale");
  });

  it("answers every read of a stalled mount's record only a second after it began, however late it comes (#194)", async () => {
    const fifo = path.join(await temporary(), "state");
    await execFileAsync("mkfifo", [fifo]);
    const digest = `sha256:${"0".repeat(64)}`;
    stalledRecord(fifo, digest);
    // The guard's own read. The first comes at once; the second after a longer gap than the writer's
    // wait, which a writer that waited before opening would answer at once.
    for (const gap of [0, 1_500]) {
      await sleep(gap);
      const began = performance.now();
      const { stdout } = await execFileAsync("head", ["-c", "200", fifo]);
      const took = performance.now() - began;
      expect(stdout).toBe(`open ${digest}\n`);
      expect(took).toBeGreaterThanOrEqual(1_000);
    }
  });

  it(`ends it within ${CLOSE_BOUND_MS} ms when the guard's reads block (a stalled mount), and a delayed evaluation never renews`, async () => {
    const container = await gated();
    await container.open();
    const connection = await establish(container.port);
    // The record becomes a FIFO: every read of it blocks until a writer comes, as on a stalled mount.
    // A writer answers each read `open` with the right digest, but only a second after the read began:
    // every evaluation is a delayed one that would allow.
    const state = path.join(container.gate, "state");
    await rm(state);
    await execFileAsync("mkfifo", [state]);
    const blocked = performance.now();
    const blockedAt = await uptime();
    const writer = stalledRecord(state, container.digest);
    const leases: number[] = [];
    const sampling = (async () => {
      const until = performance.now() + 5_000;
      while (performance.now() < until) {
        const lease = await leaseValue(container.run);
        if (lease !== undefined) leases.push(lease);
        await sleep(50);
      }
    })();
    const ended = (await connection.ended) - blocked;
    console.log(
      `remote gate: blocked reads: the established connection ended ${Math.round(ended)} ms later`,
    );
    expect(ended).toBeLessThanOrEqual(CLOSE_BOUND_MS);
    expect(await closedWithin(container.port, blocked, "blocked reads")).toBeLessThanOrEqual(
      CLOSE_BOUND_MS,
    );
    await sampling;
    // No lease from an evaluation that began after the reads blocked: each one finished too late.
    expect(leases.length).toBeGreaterThan(0);
    expect(Math.max(...leases)).toBeLessThanOrEqual(blockedAt);
    expect(await connectable(container.port)).toBe(false);
    expect(container.output()).toMatch(/closed \((slow|busy)\)/u);
    // Readable again: a fresh evaluation opens it again.
    process.kill(-(writer.pid as number), "SIGKILL");
    await sleep(100);
    await rm(state, { force: true });
    await writeFile(state, `open ${container.digest}\n`);
    await until(() => connectable(container.port), 15_000);
  });

  it(`ends it within ${CLOSE_BOUND_MS} ms when the guard is killed, and the enforcer exits so Docker starts it afresh`, async () => {
    const container = await gated();
    await container.open();
    const connection = await establish(container.port);
    const listenerPid = Number(
      (await readFile(path.join(container.run, "listener.pid"), "utf8")).trim(),
    );
    expect(await processState(listenerPid)).toMatch(/^[RS]$/u);
    process.kill(await container.guard(), "SIGKILL");
    const killed = performance.now();
    const ended = (await connection.ended) - killed;
    console.log(
      `remote gate: guard killed: the established connection ended ${Math.round(ended)} ms later`,
    );
    expect(ended).toBeLessThanOrEqual(CLOSE_BOUND_MS);
    const { code, at } = await container.exited;
    expect(code).toBe(70);
    expect(at - killed).toBeLessThanOrEqual(CLOSE_BOUND_MS);
    // The listener itself is gone (or a zombie no one reaps), not just unreachable: once the kernel has
    // finished the KILL, which can be a moment after the enforcer exits.
    await until(async () => ["", "Z"].includes(await processState(listenerPid)), 1_000);
    expect(await connectable(container.port)).toBe(false);
  });

  it("reports in its health check, and a health check that fails or hangs changes nothing", async () => {
    const container = await gated();
    await container.open();
    const env = {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      EKKLESIA_REMOTE_RUN: container.run,
      EKKLESIA_REMOTE_GATE: container.gate,
      EKKLESIA_REMOTE_SOURCE: container.source,
    };
    const check = () =>
      new Promise<number | null>((resolve) =>
        spawn("sh", [guardScript, "--check"], { env }).on("exit", (code) => resolve(code)),
      );
    expect(await check()).toBe(0);
    // A check that hangs, as one past Docker's timeout: the listener and the lease go on.
    const hung = spawn("sh", [guardScript, "--check"], { env, detached: true });
    process.kill(hung.pid as number, "SIGSTOP");
    cleanups.push(() => {
      try {
        process.kill(hung.pid as number, "SIGKILL");
      } catch {}
    });
    const before = await leaseValue(container.run);
    await sleep(3_000);
    expect(await connectable(container.port)).toBe(true);
    expect((await leaseValue(container.run)) ?? 0).toBeGreaterThan(before ?? 0);
    // A failing check (the guard stopped): it reports, and the enforcer alone ends the listener.
    const files = async () =>
      Object.fromEntries(
        await Promise.all(
          (await readdir(container.run)).map(async (name) => [
            name,
            (await stat(path.join(container.run, name))).mtimeMs,
          ]),
        ),
      );
    const guard = await container.guard();
    process.kill(guard, "SIGSTOP");
    // Past the guard's 3 s heartbeat bound. Before it, the check reports a stale lease only while the
    // listener still runs: once the enforcer has killed it, half a second or so later, the guard's own
    // bound is the one that reports (ADR 0104 §13, "The health check reports, nothing more").
    await sleep(3_500);
    const snapshot = await files();
    expect(await check()).toBe(1);
    expect(await check()).toBe(1);
    expect(await files()).toEqual(snapshot);
    process.kill(guard, "SIGCONT");
  });
});
