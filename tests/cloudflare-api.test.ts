import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { Server } from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import { rootCertificates } from "node:tls";
import { afterEach, describe, expect, it } from "vitest";
import {
  type Client,
  CloudflareError,
  createClient,
  FORBIDDEN_ENVIRONMENT,
  forbiddenEnvironment,
  httpsTransport,
  LIMITS,
  type Limits,
  parseToken,
  retryAfterMs,
  sameRules,
  type Transport,
} from "../deploy/scripts/cloudflare-api.mjs";
import { API_PATH, ORIGIN, TRUST } from "../deploy/scripts/cloudflare-endpoint.mjs";
import { type CloudflareFake, createCloudflareFake } from "../scripts/lib/cloudflare-fake.mjs";
import { repositoryRoot } from "./release-test-support.ts";

// The Cloudflare API client (ADR 0109 §3, §10; slice S3c part 1): its fixed endpoint, the
// environment it refuses, and its HTTP rules, each proved against the TEST-ONLY fake of the API,
// in-process and over HTTPS with a TEST-ONLY CA made here.

const TOKEN = "TEST-ONLY-admin-token-0123456789abcdef";
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const OTHER_ACCOUNT = "fedcba9876543210fedcba9876543210";
const ZONE = "00112233445566778899aabbccddeeff";
const OTHER_ZONE = "ffeeddccbbaa99887766554433221100";
const scripts = path.join(repositoryRoot, "deploy", "scripts");

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

function fake(options: { nameFilter?: "exact" | "prefix" } = {}): CloudflareFake {
  return createCloudflareFake({
    token: TOKEN,
    accounts: [
      { id: ACCOUNT, zones: [{ id: ZONE, name: "installer.test" }] },
      { id: OTHER_ACCOUNT, zones: [{ id: OTHER_ZONE, name: "elsewhere.test" }] },
    ],
    ...options,
  });
}

const QUICK: Limits = {
  ...LIMITS,
  requestTimeoutMs: 200,
  backoffMs: 1,
  retryAfterMaxMs: 5_000,
};

function client(
  transport: Transport,
  options: { limits?: Limits; waits?: number[]; now?: () => number } = {},
): Client {
  const waits = options.waits ?? [];
  return createClient({
    token: TOKEN,
    origin: "https://api.cloudflare.test",
    apiPath: API_PATH,
    trust: [],
    transport,
    limits: options.limits ?? QUICK,
    ...(options.now ? { now: options.now } : {}),
    sleep: async (ms) => {
      waits.push(ms);
    },
  });
}

async function failure(promise: Promise<unknown>): Promise<CloudflareError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(CloudflareError);
    return error as CloudflareError;
  }
  throw new Error("expected a CloudflareError");
}

/** A transport answering every request with one envelope, for the shapes the fake never makes. */
function answering(status: number, body: unknown): Transport {
  return async () => ({
    status,
    headers: { "content-type": "application/json" },
    body: Buffer.from(typeof body === "string" ? body : JSON.stringify(body)),
  });
}

function count(world: CloudflareFake, method: string, pattern: RegExp): number {
  return world.requests.filter((r) => r.method === method && pattern.test(r.path)).length;
}

describe("the endpoint module (ADR 0109 §3, §10): one origin and one trust, from nowhere else", () => {
  it("names Cloudflare's API and Node's bundled public trust", () => {
    expect(ORIGIN).toBe("https://api.cloudflare.com");
    expect(API_PATH).toBe("/client/v4");
    expect([...TRUST]).toEqual([...rootCertificates]);
    expect(Object.isFrozen(TRUST)).toBe(true);
  });

  it("reads no environment variable, argument or file", async () => {
    const source = await readFile(path.join(scripts, "cloudflare-endpoint.mjs"), "utf8");
    const code = source
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("//"))
      .join("\n");
    const imports = [...code.matchAll(/from\s+"([^"]+)"/gu)].map((match) => match[1]);
    expect(imports).toEqual(["node:tls"]);
    for (const forbidden of [
      /process/u,
      /import\(/u,
      /require\(/u,
      /readFile/u,
      /\benv\b/u,
      /argv/u,
    ]) {
      expect(code).not.toMatch(forbidden);
    }
  });

  it("is the only place the client's module names an origin or a trust", async () => {
    // The one address the tunnel module names is where the tunnel's ingress sends visitors, the
    // exposure gate inside the installation (ADR 0109 §6): never anywhere the client sends a request.
    const gate = 'export const GATE_SERVICE = "https://tunnel-gate:8443";';
    for (const file of ["cloudflare-api.mjs", "cloudflare-tunnel.mjs", "cloudflare-ledger.mjs"]) {
      let source = await readFile(path.join(scripts, file), "utf8");
      if (file === "cloudflare-tunnel.mjs") {
        expect(source.split(gate)).toHaveLength(2);
        source = source.replace(gate, "");
      }
      expect(source, file).not.toMatch(/https:\/\/[a-z]/u);
      expect(source, file).not.toMatch(/rootCertificates|NODE_EXTRA_CA_CERTS\b(?!",)/u);
    }
  });
});

describe("the client's environment (ADR 0109 §3): nothing that could change its trust or route", () => {
  it("names every variable it refuses, set even when empty", () => {
    expect(FORBIDDEN_ENVIRONMENT).toEqual(
      expect.arrayContaining([
        "NODE_OPTIONS",
        "NODE_EXTRA_CA_CERTS",
        "NODE_TLS_REJECT_UNAUTHORIZED",
        "SSL_CERT_FILE",
        "SSL_CERT_DIR",
        "HTTPS_PROXY",
        "https_proxy",
        "HTTP_PROXY",
        "NO_PROXY",
      ]),
    );
    expect(forbiddenEnvironment({ PATH: "/bin", HTTPS_PROXY: "" })).toEqual(["HTTPS_PROXY"]);
    expect(forbiddenEnvironment({ PATH: "/bin", HOME: "/root" })).toEqual([]);
  });

  const cli = path.join(scripts, "cloudflare-tunnel.mjs");
  const args = [
    "check",
    "--installation",
    "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0",
    "--account",
    ACCOUNT,
    "--zone",
    ZONE,
    "--generation",
    "1",
    "--ledger",
    "/nonexistent/ledger",
    "--",
    "church.installer.test",
  ];

  it.each([
    ["NODE_EXTRA_CA_CERTS", "/nonexistent/ca.pem"],
    ["HTTPS_PROXY", "http://127.0.0.1:9"],
    ["SSL_CERT_FILE", ""],
    ["NODE_TLS_REJECT_UNAUTHORIZED", "0"],
  ])("refuses to start with %s set, before reading the token or calling anything", (name, value) => {
    const run = spawnSync(process.execPath, [cli, ...args], {
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", [name]: value },
      input: `${TOKEN}\n`,
      encoding: "utf8",
      timeout: 20_000,
    });
    expect(run.status).toBe(2);
    expect(run.stdout).toContain(`refused: ${name} set in the environment`);
    expect(run.stdout + run.stderr).not.toContain(TOKEN);
  });

  it("refuses arguments it does not take exactly, and a token that is not one", () => {
    const env = { PATH: process.env.PATH ?? "/usr/bin:/bin" };
    const bad = spawnSync(process.execPath, [cli, ...args.slice(0, -1), "Church.Installer.Test"], {
      env,
      input: `${TOKEN}\n`,
      encoding: "utf8",
      timeout: 20_000,
    });
    expect(bad.status).toBe(2);
    expect(bad.stdout).toContain("refused: the arguments");
    const notToken = spawnSync(process.execPath, [cli, ...args], {
      env,
      input: "two words\n",
      encoding: "utf8",
      timeout: 20_000,
    });
    expect(notToken.status).toBe(2);
    expect(notToken.stdout).toContain("standard input did not hold one administrative token");
    expect(parseToken(Buffer.from(`${TOKEN}\n`))).toBe(TOKEN);
    expect(parseToken(Buffer.from(`${TOKEN}\n\n`))).toBeNull();
    expect(parseToken(Buffer.alloc(600, "a"))).toBeNull();
  });
});

describe("the client's HTTP rules (ADR 0109 §3), against the fake in-process", () => {
  it("records success only for a 2xx whose envelope says success and whose result has the shape expected", async () => {
    const world = fake();
    await expect(client(world.transport).getZone(ZONE)).resolves.toEqual({
      id: ZONE,
      name: "installer.test",
      account: ACCOUNT,
    });
    const unsuccessful = await failure(
      client(answering(200, { success: false, errors: [], messages: [], result: null })).getZone(
        ZONE,
      ),
    );
    expect(unsuccessful.kind).toBe("shape");
    const misshapen = await failure(
      client(
        answering(200, { success: true, errors: [], messages: [], result: { id: ZONE } }),
      ).getZone(ZONE),
    );
    expect(misshapen.kind).toBe("shape");
    const notJson = await failure(client(answering(200, "<html>")).getZone(ZONE));
    expect(notJson.kind).toBe("shape");
    // A creation answered in the wrong shape may still have been made.
    const created = await failure(
      client(answering(200, { success: true, errors: [], messages: [], result: {} })).createTunnel(
        ACCOUNT,
        "a-name",
      ),
    );
    expect([created.kind, created.applied]).toEqual(["shape", "unknown"]);
  });

  it("sanitizes errors: the operation, the status and Cloudflare's numeric codes, never a body or the token", async () => {
    const error = await failure(
      client(
        answering(400, {
          success: false,
          errors: [{ code: 1003, message: `TEST-ONLY body text ${TOKEN}` }, { code: "x" }],
          messages: [],
          result: null,
        }),
      ).createTunnel(ACCOUNT, "a-name"),
    );
    expect(error.message).toBe(
      "Cloudflare refused to create the tunnel (HTTP 400, Cloudflare error 1003).",
    );
    expect([error.kind, error.applied, error.status]).toEqual(["refused", "no", 400]);
    expect(JSON.stringify(error)).not.toContain(TOKEN);
    const world = fake();
    const notFound = await failure(client(world.transport).getZone(OTHER_ZONE.replace("f", "0")));
    expect(notFound.notFound).toBe(true);
  });

  it("refuses a redirect, never following it", async () => {
    const world = fake();
    world.inject({ redirect: "https://elsewhere.invalid/client/v4/zones" }, { method: "GET" });
    const error = await failure(client(world.transport).getZone(ZONE));
    expect(error.kind).toBe("redirect");
    expect(world.requests).toHaveLength(1);
    world.inject({ redirect: "https://elsewhere.invalid/" }, { method: "POST" });
    const creation = await failure(client(world.transport).createTunnel(ACCOUNT, "a-name"));
    expect([creation.kind, creation.applied]).toEqual(["redirect", "unknown"]);
  });

  it("waits as Retry-After asks after a 429, within its bound, and never beyond it", async () => {
    const world = fake();
    const waits: number[] = [];
    world.inject({ status: 429, retryAfter: 2 }, { method: "GET", times: 2 });
    await expect(client(world.transport, { waits }).getZone(ZONE)).resolves.toMatchObject({
      id: ZONE,
    });
    expect(waits).toEqual([2_000, 2_000]);
    world.inject({ status: 429, retryAfter: 3_600 }, { method: "GET" });
    const longer: number[] = [];
    const error = await failure(client(world.transport, { waits: longer }).getZone(ZONE));
    expect([error.kind, error.status]).toEqual(["rate-limited", 429]);
    expect(longer).toEqual([]);
    // A 429 made nothing, so a creation asked to wait is retried too.
    world.inject({ status: 429, retryAfter: 1 }, { method: "POST" });
    await expect(client(world.transport).createTunnel(ACCOUNT, "a-name")).resolves.toMatchObject({
      name: "a-name",
    });
    expect(world.tunnels()).toHaveLength(1);
    expect(
      retryAfterMs("Wed, 21 Oct 2015 07:28:00 GMT", Date.parse("Wed, 21 Oct 2015 07:27:30 GMT")),
    ).toBe(30_000);
  });

  it("retries a read after a 5xx or a lost answer, within its bound, and never resends a change", async () => {
    const world = fake();
    world.inject({ status: 503 }, { method: "GET", times: 2 });
    await expect(client(world.transport).getZone(ZONE)).resolves.toMatchObject({ id: ZONE });
    world.inject({ status: 500 }, { method: "GET", times: LIMITS.retries + 1 });
    const unavailable = await failure(client(world.transport).getZone(ZONE));
    expect([unavailable.kind, unavailable.status]).toEqual(["unavailable", 500]);

    world.inject({ status: 502, apply: true }, { method: "POST" });
    const before = count(world, "POST", /cfd_tunnel$/u);
    const ambiguous = await failure(client(world.transport).createTunnel(ACCOUNT, "made-anyway"));
    expect([ambiguous.kind, ambiguous.applied]).toEqual(["ambiguous", "unknown"]);
    expect(count(world, "POST", /cfd_tunnel$/u) - before).toBe(1);

    world.inject("lose-response", { method: "POST" });
    const lost = await failure(client(world.transport).createTunnel(ACCOUNT, "answer-lost"));
    expect([lost.kind, lost.applied]).toEqual(["ambiguous", "unknown"]);
    expect(world.tunnels().map((t) => t.name)).toEqual(["made-anyway", "answer-lost"]);

    // A connection that failed before it could reach Cloudflare sent nothing: retried.
    world.inject("reset-before", { method: "POST" });
    await expect(
      client(world.transport).createTunnel(ACCOUNT, "after-a-reset"),
    ).resolves.toMatchObject({
      name: "after-a-reset",
    });
    expect(world.tunnels()).toHaveLength(3);
  });

  it("bounds each request's time, each answer's size, the pages read and the phase's whole time", async () => {
    const world = fake();
    world.inject({ delayMs: 1_000 }, { method: "GET", times: LIMITS.retries + 1 });
    const slow = await failure(client(world.transport).getZone(ZONE));
    expect(slow.kind).toBe("unavailable");
    expect(slow.message).toContain("no answer in time");

    world.inject({ oversize: QUICK.responseBytes + 1 }, { method: "GET" });
    const large = await failure(client(world.transport).getZone(ZONE));
    expect(large.kind).toBe("bounds");

    for (let i = 0; i < 5; i += 1) world.addTunnel({ account: ACCOUNT, name: "many" });
    const paged = client(world.transport, { limits: { ...QUICK, perPage: 2, pages: 2 } });
    const pages = await failure(paged.listTunnels(ACCOUNT, "many"));
    expect([pages.kind, pages.message]).toEqual([
      "bounds",
      "the request to list the tunnels by name went beyond its bounds (more pages than allowed).",
    ]);
    const enough = client(world.transport, { limits: { ...QUICK, perPage: 2, pages: 3 } });
    await expect(enough.listTunnels(ACCOUNT, "many")).resolves.toHaveLength(5);

    let clock = 0;
    const timed = client(world.transport, {
      now: () => clock,
      limits: { ...QUICK, phaseMs: 1_000 },
    });
    await expect(timed.getZone(ZONE)).resolves.toMatchObject({ id: ZONE });
    clock = 1_001;
    const late = await failure(timed.getZone(ZONE));
    expect(late.kind).toBe("bounds");
  });

  it("uses a listing only when its paging proves it complete and consistent (ADR 0109 §7)", async () => {
    const list = `/accounts/${ACCOUNT}/cfd_tunnel`;
    const lister = (world: ReturnType<typeof fake>) =>
      client(world.transport, { limits: { ...QUICK, perPage: 2, pages: 5 } });
    const listed = (world: ReturnType<typeof fake>) =>
      world.requests.filter((request) => request.path.endsWith("/cfd_tunnel")).length;

    // Cloudflare's total_count is the total without the listing's filters: other tunnels in the
    // account count in it, and a complete, short listing by name is still used. An empty one too.
    const crowded = fake();
    for (let i = 0; i < 7; i += 1) crowded.addTunnel({ account: ACCOUNT, name: `other-${i}` });
    const mine = crowded.addTunnel({ account: ACCOUNT, name: "mine" }).id;
    const one = await lister(crowded).listTunnels(ACCOUNT, "mine");
    expect(one.map((tunnel) => tunnel.id)).toEqual([mine]);
    await expect(lister(crowded).listTunnels(ACCOUNT, "none")).resolves.toEqual([]);
    expect(listed(crowded)).toBe(2);

    // The listing ends at the first page shorter than Cloudflare's page size, and a full page is
    // always followed by the next one, here an empty one.
    const full = fake();
    for (let i = 0; i < 4; i += 1) full.addTunnel({ account: ACCOUNT, name: "few" });
    await expect(lister(full).listTunnels(ACCOUNT, "few")).resolves.toHaveLength(4);
    expect(listed(full)).toBe(3);

    // Cloudflare may answer with a smaller page than asked for: its own page size is honored, and
    // every page is read.
    const smaller = fake();
    const made = [0, 1, 2].map(() => smaller.addTunnel({ account: ACCOUNT, name: "few" }).id);
    smaller.inject({ paging: { perPage: 1 } }, { method: "GET", path: list, times: 10 });
    const found = await lister(smaller).listTunnels(ACCOUNT, "few");
    expect(found.map((tunnel) => tunnel.id)).toEqual(made);
    expect(listed(smaller)).toBe(4);

    // Anything that does not add up is refused, naming no tunnel: each of these would otherwise
    // have ended the listing early or counted an item twice.
    const cases: [string, Record<string, unknown>, string][] = [
      ["no paging facts", { omit: true }, "its paging facts are missing"],
      ["no page size", { info: { per_page: null } }, "its paging facts are missing"],
      ["another page", { info: { page: 2 } }, "another page was answered"],
      [
        "a page size larger than asked for",
        { info: { per_page: 3 } },
        "a larger page than asked for was used",
      ],
      [
        "a page larger than the size it states",
        { info: { per_page: 1 } },
        "a page holds more than its size",
      ],
      ["a total smaller than what is listed", { info: { total_count: 1 } }, "more is listed"],
      ["a total that is not a count", { info: { total_count: "4" } }, "its total is not a count"],
      ["the same items on every page", { repeat: true }, "an item was listed twice"],
    ];
    for (const [what, paging, detail] of cases) {
      const world = fake();
      for (let i = 0; i < 4; i += 1) world.addTunnel({ account: ACCOUNT, name: "few" });
      world.inject({ paging }, { method: "GET", path: list, times: 10 });
      const refused = await failure(lister(world).listTunnels(ACCOUNT, "few"));
      expect([what, refused.kind]).toEqual([what, "paging"]);
      expect(refused.message, what).toContain(detail);
      expect(refused.message, what).toContain(
        "Cloudflare's answer to list the tunnels by name was not a complete, consistent listing",
      );
    }

    // The page size changing between pages.
    const shifting = fake();
    for (let i = 0; i < 3; i += 1) shifting.addTunnel({ account: ACCOUNT, name: "few" });
    shifting.inject({ paging: {} }, { method: "GET", path: list });
    shifting.inject({ paging: { perPage: 1 } }, { method: "GET", path: list });
    const changed = await failure(lister(shifting).listTunnels(ACCOUNT, "few"));
    expect([changed.kind, changed.message]).toEqual([
      "paging",
      "Cloudflare's answer to list the tunnels by name was not a complete, consistent listing (the page size changed between pages): nothing is chosen from it.",
    ]);

    // A listing that never ends within the page bound is refused too.
    const endless = fake();
    for (let i = 0; i < 12; i += 1) endless.addTunnel({ account: ACCOUNT, name: "few" });
    const bounded = await failure(lister(endless).listTunnels(ACCOUNT, "few"));
    expect(bounded.kind).toBe("bounds");
  });

  it("reads DNS records by the same paging rule, the zone's other records counting in the total", async () => {
    const world = fake();
    const records = client(world.transport, { limits: { ...QUICK, perPage: 2, pages: 5 } });
    for (let i = 0; i < 5; i += 1) {
      world.addRecord(ZONE, { name: `other-${i}.installer.test`, type: "A", content: "192.0.2.1" });
    }
    await expect(records.listRecords(ZONE, "app.installer.test")).resolves.toEqual([]);
    world.inject({ paging: { info: { per_page: 5 } } }, { method: "GET", path: /\/dns_records$/u });
    const refused = await failure(records.listRecords(ZONE, "app.installer.test"));
    expect(refused.kind).toBe("paging");
  });

  it("takes a tunnel's connectors as one listing, refused when it is not the whole list", async () => {
    const world = fake();
    const tunnel = world.addTunnel({ account: ACCOUNT, name: "connected" });
    world.connect(tunnel.id);
    const connectors = client(world.transport);
    await expect(connectors.listConnections(ACCOUNT, tunnel.id)).resolves.toHaveLength(1);
    world.inject(
      { paging: { info: { total_count: 2 } } },
      { method: "GET", path: /\/connections$/u },
    );
    // The connections endpoint is not paged: an answer that says it is not all of it is refused.
    const partial = await failure(connectors.listConnections(ACCOUNT, tunnel.id));
    expect(partial.kind).toBe("paging");
  });

  it("sends the token to the fixed origin alone, as a bearer token", async () => {
    const world = fake();
    await client(world.transport).getZone(ZONE);
    expect(world.requests.every((request) => request.authorized)).toBe(true);
    const wrong = createClient({
      token: "TEST-ONLY-another-token-000000",
      origin: "https://api.cloudflare.test",
      apiPath: API_PATH,
      trust: [],
      transport: world.transport,
      limits: QUICK,
    });
    const error = await failure(wrong.getZone(ZONE));
    expect([error.status, error.codes]).toEqual([403, [10000]]);
    expect(() =>
      createClient({
        token: TOKEN,
        origin: "http://api.cloudflare.test",
        apiPath: API_PATH,
        trust: [],
      }),
    ).toThrow();
    expect(() =>
      createClient({
        token: TOKEN,
        origin: "https://api.cloudflare.test/x",
        apiPath: API_PATH,
        trust: [],
      }),
    ).toThrow();
  });
});

describe("the client over HTTPS (ADR 0109 §3, §10): verified against the trust it is given alone", () => {
  async function testCa(): Promise<{ ca: string; key: string; cert: string }> {
    const work = await mkdtemp(path.join(tmpdir(), "ekklesia-cloudflare-ca-"));
    cleanups.push(() => rm(work, { recursive: true, force: true }));
    execFileSync(
      "bash",
      [
        "-c",
        `set -e
        cd "$1"
        openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout ca.key -out ca.crt \
          -subj /CN=TEST-ONLY-cloudflare-fake-ca -days 1 \
          -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign 2>/dev/null
        openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout server.key -out server.csr \
          -subj /CN=localhost 2>/dev/null
        printf 'subjectAltName=DNS:localhost\\nbasicConstraints=CA:FALSE\\nextendedKeyUsage=serverAuth\\n' >ext
        openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -out server.crt \
          -days 1 -extfile ext 2>/dev/null`,
        "make-ca",
        work,
      ],
      { stdio: "ignore" },
    );
    const read = (name: string) => readFile(path.join(work, name), "utf8");
    return {
      ca: await read("ca.crt"),
      key: await read("server.key"),
      cert: await read("server.crt"),
    };
  }

  async function served(
    world: CloudflareFake,
    material: { key: string; cert: string },
  ): Promise<string> {
    const server: Server = await world.serve({ ...material, host: "127.0.0.1" });
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no address");
    return `https://localhost:${address.port}`;
  }

  function overHttps(origin: string, trust: readonly string[]): Client {
    return createClient({
      token: TOKEN,
      origin,
      apiPath: API_PATH,
      trust,
      transport: httpsTransport,
      limits: { ...QUICK, requestTimeoutMs: 5_000, retries: 0 },
    });
  }

  it("verifies the origin against the given trust: the TEST-ONLY CA is accepted, public trust refuses it", async () => {
    const material = await testCa();
    const world = fake();
    const origin = await served(world, material);
    await expect(overHttps(origin, [material.ca]).getZone(ZONE)).resolves.toMatchObject({
      id: ZONE,
    });
    expect(world.requests).toHaveLength(1);
    const refused = await failure(overHttps(origin, TRUST).getZone(ZONE));
    expect([refused.kind, refused.applied]).toEqual(["trust", "no"]);
    // The TLS handshake failed: no request, and no token, reached the server.
    expect(world.requests).toHaveLength(1);
  });

  it("never sends the token to a redirect's address", async () => {
    const material = await testCa();
    const world = fake();
    const elsewhere = fake();
    const origin = await served(world, material);
    const target = await served(elsewhere, material);
    world.inject({ redirect: `${target}/client/v4/zones/${ZONE}` }, { method: "GET" });
    const error = await failure(overHttps(origin, [material.ca]).getZone(ZONE));
    expect(error.kind).toBe("redirect");
    expect(elsewhere.requests).toEqual([]);
  });

  it("bounds an answer's size, and a lost answer to a change is ambiguous", async () => {
    const material = await testCa();
    const world = fake();
    const origin = await served(world, material);
    world.inject({ oversize: QUICK.responseBytes + 10 }, { method: "GET" });
    expect((await failure(overHttps(origin, [material.ca]).getZone(ZONE))).kind).toBe("bounds");
    world.inject("lose-response", { method: "POST" });
    const lost = await failure(overHttps(origin, [material.ca]).createTunnel(ACCOUNT, "lost"));
    expect([lost.kind, lost.applied]).toEqual(["ambiguous", "unknown"]);
    expect(world.tunnels().map((t) => t.name)).toEqual(["lost"]);
  });
});

describe("ingress rules, compared as they route (ADR 0109 §4)", () => {
  const first = <T>(rules: T[]): T => {
    const [rule] = rules;
    if (rule === undefined) throw new Error("no rule");
    return rule;
  };
  const open = [
    {
      hostname: "church.installer.test",
      service: "https://tunnel-gate:8443",
      originRequest: {
        originServerName: "church.installer.test",
        caPool: "/etc/ekklesia/ca.crt",
        noTLSVerify: false,
      },
    },
    { service: "http_status:404" },
  ];

  it("ignores defaults Cloudflare may fill in, and nothing that changes the routing", () => {
    const filled = structuredClone(open);
    (first(filled).originRequest as Record<string, unknown>).connectTimeout = 0;
    delete (first(filled).originRequest as Record<string, unknown>).noTLSVerify;
    expect(sameRules(open, filled)).toBe(true);
    const insecure = structuredClone(open);
    (first(insecure).originRequest as Record<string, unknown>).noTLSVerify = true;
    expect(sameRules(open, insecure)).toBe(false);
    const elsewhere = structuredClone(open);
    first(elsewhere).service = "https://elsewhere.invalid";
    expect(sameRules(open, elsewhere)).toBe(false);
    const host = structuredClone(open);
    (first(host).originRequest as Record<string, unknown>).httpHostHeader = "elsewhere.invalid";
    expect(sameRules(open, host)).toBe(false);
    expect(sameRules(open, open.slice(1))).toBe(false);
    expect(sameRules(null, null)).toBe(true);
    expect(sameRules(null, open)).toBe(false);
  });
});
