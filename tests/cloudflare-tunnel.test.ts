import { execFile } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { type Client, createClient, LIMITS } from "../deploy/scripts/cloudflare-api.mjs";
import {
  emptyLedger,
  type Ledger,
  readLedger,
  recordComment,
  tunnelName,
  validateLedger,
  writeLedger,
} from "../deploy/scripts/cloudflare-ledger.mjs";
import {
  ATTEMPTS_PER_RUN,
  CLOSED_RULES,
  CONNECTORS_GONE_WAIT_MS,
  CONNECTORS_POLL_MS,
  checkZone,
  inventory,
  inZone,
  ledgerStatus,
  loadLedger,
  openRules,
  type PhaseOptions,
  parseArguments,
  runPhase,
  Stop,
  verifyLedger,
  writeIngress,
} from "../deploy/scripts/cloudflare-tunnel.mjs";
import { type CloudflareFake, createCloudflareFake } from "../scripts/lib/cloudflare-fake.mjs";

// The managed tunnel's provisioning at Cloudflare (ADR 0109 §2, §4-§7; slice S3c part 1), against the
// TEST-ONLY fake of the API: the zone checks, the ledger, the primary tunnel and its attempts, late
// and ambiguous outcomes, drift, the closed ingress and the connector's token. Each run of runPhase
// stands for one run of the client's container: it reads the ledger afresh.

const TOKEN = "TEST-ONLY-admin-token-0123456789abcdef";
const INSTALLATION = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const OTHER_ACCOUNT = "fedcba9876543210fedcba9876543210";
const ZONE = "00112233445566778899aabbccddeeff";
const OTHER_ZONE = "ffeeddccbbaa99887766554433221100";
const HOST = "church.installer.test";
const HOSTS = [HOST, "storage.church.installer.test"];

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

class Killed extends Error {}

/** nth: a list's entry that the test knows is there. */
function nth<T>(list: readonly T[], index = 0): T {
  const entry = list[index];
  if (entry === undefined) throw new Error(`no entry ${index}`);
  return entry;
}

interface World {
  fake: CloudflareFake;
  client: Client;
  options: PhaseOptions;
  lines: string[];
  run(hooks?: { kill?: string; onSleep?: () => void }): Promise<void>;
  ledger(): Promise<Ledger>;
}

async function world(fakeOptions: { nameFilter?: "exact" | "prefix" } = {}): Promise<World> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-cloudflare-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const staging = path.join(directory, "staging");
  await mkdir(staging, { mode: 0o700 });
  const fake = createCloudflareFake({
    token: TOKEN,
    accounts: [
      { id: ACCOUNT, zones: [{ id: ZONE, name: "installer.test" }] },
      { id: OTHER_ACCOUNT, zones: [{ id: OTHER_ZONE, name: "elsewhere.test" }] },
    ],
    ...fakeOptions,
  });
  const client = createClient({
    token: TOKEN,
    origin: "https://api.cloudflare.test",
    apiPath: "/client/v4",
    trust: [],
    transport: fake.transport,
    limits: { ...LIMITS, backoffMs: 1, requestTimeoutMs: 500 },
    sleep: async () => {},
  });
  const options: PhaseOptions = {
    phase: "provision",
    installation: INSTALLATION,
    account: ACCOUNT,
    zone: ZONE,
    generation: 1,
    ledger: path.join(directory, "ledger"),
    staging,
    fresh: true,
    fault: null,
    connector: null,
    hostnames: HOSTS,
  };
  const lines: string[] = [];
  return {
    fake,
    client,
    options,
    lines,
    async run(hooks = {}) {
      await runPhase(options, client, {
        say: (line) => lines.push(line),
        sleep: async () => hooks.onSleep?.(),
        fault: (point) => {
          if (point === hooks.kill) throw new Killed(point);
        },
      });
    },
    async ledger() {
      const ledger = await readLedger(options.ledger);
      if (ledger === null) throw new Error("no ledger");
      return ledger;
    },
  };
}

async function stopped(promise: Promise<unknown>): Promise<Stop> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(Stop);
    return error as Stop;
  }
  throw new Error("expected a Stop");
}

const posts = (w: World) => w.fake.requests.filter((r) => r.method === "POST").length;
const puts = (w: World) => w.fake.requests.filter((r) => r.method === "PUT").length;
const generationOf = async (w: World) => nth((await w.ledger()).generations);

describe("the zone (ADR 0109 §2): checked first, read only", () => {
  it("judges a host name in the zone label by label, never as a string suffix", () => {
    expect(inZone("church.installer.test", "installer.test")).toBe(true);
    expect(inZone("installer.test", "installer.test")).toBe(true);
    expect(inZone("evilinstaller.test", "installer.test")).toBe(false);
    expect(inZone("church.installer.test.evil", "installer.test")).toBe(false);
    expect(inZone("test", "installer.test")).toBe(false);
  });

  it("refuses a zone of another account, and a host name outside the zone, before any change", async () => {
    const w = await world();
    const other = await stopped(
      checkZone(w.client, { account: ACCOUNT, zone: OTHER_ZONE, hostnames: ["a.elsewhere.test"] }),
    );
    expect(other.kind).toBe("zone");
    expect(other.message).toContain("belongs to another account");
    const outside = await stopped(
      runPhase(
        { ...w.options, hostnames: ["church.installer.test", "evilinstaller.test"] },
        w.client,
        {
          say: () => {},
        },
      ),
    );
    expect(outside.message).toBe("not in the zone installer.test: evilinstaller.test.");
    expect(w.fake.requests.every((r) => r.method === "GET")).toBe(true);
    await expect(stat(w.options.ledger)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("provisioning (ADR 0109 §6 steps 1-4): the primary tunnel, closed, and its connector's token", () => {
  it("makes one tunnel, records it before and after, closes its ingress, and writes the token to staging", async () => {
    const w = await world();
    await w.run();
    const tunnel = nth(w.fake.tunnels());
    const generation = await generationOf(w);
    expect(generation.tunnels).toHaveLength(1);
    const attempt = nth(generation.tunnels);
    expect(attempt.name).toBe(tunnelName(INSTALLATION, attempt.nonce));
    expect(attempt.name).toHaveLength(78);
    expect(attempt.nonce).toMatch(/^[0-9a-f]{32}$/u);
    expect([attempt.state, attempt.id, generation.primary]).toEqual([
      "confirmed",
      tunnel.id,
      attempt.nonce,
    ]);
    expect(tunnel).toMatchObject({ name: attempt.name, config_src: "cloudflare" });
    // Closed: the catch-all alone.
    expect(tunnel.config).toEqual({ ingress: [{ service: "http_status:404" }] });
    expect(generation.ingress).toEqual({
      state: "confirmed",
      rules: CLOSED_RULES,
      previous: null,
      version: 1,
    });
    // The connector's token, in staging, mode 400, and nowhere else.
    const token = path.join(w.options.staging ?? "", "token");
    expect(await readFile(token, "utf8")).toBe(`${w.fake.tunnel(tunnel.id).token}\n`);
    expect((await stat(token)).mode & 0o777).toBe(0o400);
    expect(await readdir(w.options.staging ?? "")).toEqual(["token"]);
    const ledgerText = await readFile(w.options.ledger, "utf8");
    for (const secret of [TOKEN, w.fake.tunnel(tunnel.id).token]) {
      expect(ledgerText).not.toContain(secret);
      expect(w.lines.join("\n")).not.toContain(secret);
    }
    expect((await stat(w.options.ledger)).mode & 0o777).toBe(0o600);
    expect(w.lines).toEqual([
      "zone installer.test: the account's, and every host name is in it",
      `tunnel ${tunnel.id} ${attempt.name}: the primary`,
      "ingress: closed, the catch-all rule alone",
      "connector token: written to the staging directory",
    ]);
  });

  it("makes no new attempt once a primary is recorded, and changes nothing a second time", async () => {
    const w = await world();
    await w.run();
    const before = {
      posts: posts(w),
      puts: puts(w),
      ledger: await readFile(w.options.ledger, "utf8"),
    };
    await w.run();
    expect([posts(w), puts(w)]).toEqual([before.posts, before.puts]);
    expect(await readFile(w.options.ledger, "utf8")).toBe(before.ledger);
    expect(w.fake.tunnels()).toHaveLength(1);
  });

  it("binds a creation whose answer was lost, found by its exact marker, and makes no second tunnel", async () => {
    const w = await world();
    w.fake.inject("lose-response", { method: "POST" });
    await w.run();
    expect(w.fake.tunnels()).toHaveLength(1);
    const generation = await generationOf(w);
    expect(generation.tunnels.map((t) => [t.state, t.id])).toEqual([
      ["confirmed", nth(w.fake.tunnels()).id],
    ]);
    expect(posts(w)).toBe(1);
  });

  it("binds nothing from a lookup whose listing is not complete and consistent, and binds it once it is", async () => {
    const w = await world();
    const listing = `/accounts/${ACCOUNT}/cfd_tunnel`;
    w.fake.inject("lose-response", { method: "POST" });
    // The lookup's listing states a larger page size than was asked for, so a short page there could
    // end it early: it is not established that exactly one eligible tunnel exists (ADR 0109 §7),
    // and the run stops, choosing nothing.
    w.fake.inject({ paging: { info: { per_page: 1000 } } }, { method: "GET", path: listing });
    const stop = await stopped(w.run());
    expect(stop.kind).toBe("paging");
    expect(stop.message).toContain("not a complete, consistent listing");
    let generation = await generationOf(w);
    expect(generation.tunnels.map((t) => [t.state, t.id])).toEqual([["unresolved", null]]);
    expect(generation.primary).toBeNull();
    expect(w.fake.tunnels()).toHaveLength(1);

    // The next run, Cloudflare answering with pages smaller than asked for and saying so: the
    // listing is complete, and the attempt is bound. No second tunnel is made.
    w.fake.inject({ paging: { perPage: 1 } }, { method: "GET", path: listing, times: 100 });
    await w.run();
    generation = await generationOf(w);
    expect(generation.tunnels.map((t) => [t.state, t.id])).toEqual([
      ["confirmed", nth(w.fake.tunnels()).id],
    ]);
    expect(w.fake.tunnels()).toHaveLength(1);
    expect(posts(w)).toBe(1);
  });

  it("keeps an attempt unresolved after empty lookups, and a late creation becomes a spare, never the primary", async () => {
    const w = await world();
    w.fake.inject("late", { method: "POST" });
    await w.run();
    let generation = await generationOf(w);
    expect(generation.tunnels.map((t) => t.state)).toEqual(["unresolved", "confirmed"]);
    const primary = nth(generation.tunnels, 1);
    expect(generation.primary).toBe(primary.nonce);
    expect(w.lines).toContain(`attempt ${nth(generation.tunnels).name}: unresolved`);

    // The first attempt lands, after every lookup of this run found nothing.
    const late = nth(w.fake.landLate());
    w.lines.length = 0;
    await w.run();
    generation = await generationOf(w);
    expect(generation.tunnels.map((t) => [t.state, t.id])).toEqual([
      ["confirmed", late],
      ["confirmed", primary.id],
    ]);
    expect(generation.primary).toBe(primary.nonce);
    expect(w.lines).toContain(`tunnel ${late} ${nth(generation.tunnels).name}: a spare`);
    // The spare is never configured.
    expect(w.fake.tunnel(late ?? "").config).toBeNull();
  });

  it("selects nothing when more than one tunnel carries one attempt's marker", async () => {
    const w = await world();
    w.fake.inject("late", { method: "POST" });
    await expect(w.run({ kill: "tunnel:ambiguous" })).rejects.toBeInstanceOf(Killed);
    const attempt = nth((await generationOf(w)).tunnels);
    // Two tunnels appear under the attempt's exact name, as a duplicated creation would make.
    w.fake.addTunnel({ account: ACCOUNT, name: attempt.name });
    w.fake.addTunnel({ account: ACCOUNT, name: attempt.name });
    const ambiguous = await stopped(w.run());
    expect(ambiguous.kind).toBe("ambiguous");
    const after = await generationOf(w);
    expect([after.primary, after.tunnels.map((t) => [t.state, t.id])]).toEqual([
      null,
      [["unresolved", null]],
    ]);
    expect(w.fake.tunnels().map((t) => [t.deleted_at, t.config])).toEqual([
      [null, null],
      [null, null],
    ]);
    expect(posts(w)).toBe(1);
  });

  it("binds the tunnel a clean answer names when the creation made two, and never touches the other", async () => {
    const w = await world();
    w.fake.inject("duplicate", { method: "POST" });
    await w.run();
    const generation = await generationOf(w);
    const made = nth(w.fake.tunnels());
    const other = nth(w.fake.tunnels(), 1);
    expect(generation.tunnels.map((t) => [t.state, t.id])).toEqual([["confirmed", made.id]]);
    expect(other.name).toBe(made.name);
    expect([other.deleted_at, other.config]).toEqual([null, null]);
  });

  it("never touches a tunnel whose marker matches only in part, and compares names itself", async () => {
    const w = await world({ nameFilter: "prefix" });
    w.fake.inject("late", { method: "POST" });
    await w
      .run({ kill: "tunnel:ambiguous" })
      .catch((error) => expect(error).toBeInstanceOf(Killed));
    const attempt = nth((await generationOf(w)).tunnels);
    const local = w.fake.addTunnel({ account: ACCOUNT, name: attempt.name, configSource: "local" });
    const longer = w.fake.addTunnel({ account: ACCOUNT, name: `${attempt.name}0` });
    const old = w.fake.addTunnel({
      account: ACCOUNT,
      name: attempt.name,
      createdAt: new Date(Date.now() - 86_400_000),
    });
    await w.run();
    const generation = await generationOf(w);
    expect(nth(generation.tunnels).state).toBe("unresolved");
    const primary = generation.tunnels.find((t) => t.nonce === generation.primary);
    expect([local.id, longer.id, old.id]).not.toContain(primary?.id);
    expect(w.lines).toContain(`tunnel ${local.id}: foreign, never touched`);
    expect(w.lines).toContain(`tunnel ${old.id}: foreign, never touched`);
    for (const id of [local.id, longer.id, old.id]) {
      expect(w.fake.tunnel(id).config).toBeNull();
    }
  });

  it("makes at most three attempts in one run, each recorded, and stops with them unresolved", async () => {
    const w = await world();
    w.fake.inject({ status: 500 }, { method: "POST", times: ATTEMPTS_PER_RUN });
    const error = await stopped(w.run());
    expect(error.kind).toBe("unresolved");
    const generation = await generationOf(w);
    expect(generation.tunnels.map((t) => t.state)).toEqual([
      "unresolved",
      "unresolved",
      "unresolved",
    ]);
    expect([posts(w), w.fake.tunnels().length]).toEqual([3, 0]);
    // The next run looks each up again, then makes a new attempt.
    await w.run();
    expect((await generationOf(w)).tunnels.map((t) => t.state)).toEqual([
      "unresolved",
      "unresolved",
      "unresolved",
      "confirmed",
    ]);
  });

  it("records a refused creation as refused, and stops", async () => {
    const w = await world();
    w.fake.inject({ status: 403, codes: [10000] }, { method: "POST" });
    const error = await stopped(w.run());
    expect(error.message).toBe(
      "Cloudflare refused to create the tunnel (HTTP 403, Cloudflare error 10000).",
    );
    expect((await generationOf(w)).tunnels.map((t) => t.state)).toEqual(["refused"]);
  });

  it.each([
    ["tunnel:intended", ["unresolved", "confirmed"], 1],
    ["tunnel:answered", ["confirmed"], 1],
    ["tunnel:created", ["confirmed"], 1],
    ["tunnel:primary", ["confirmed"], 1],
  ])("killed at %s, the next run converges on one primary, never replacing it", async (point, states, made) => {
    const w = await world();
    await expect(w.run({ kill: point })).rejects.toBeInstanceOf(Killed);
    const before = await generationOf(w);
    await w.run();
    const generation = await generationOf(w);
    expect(generation.tunnels.map((t) => t.state)).toEqual(states);
    expect(w.fake.tunnels()).toHaveLength(made);
    if (before.primary !== null) expect(generation.primary).toBe(before.primary);
    expect(generation.ingress?.state).toBe("confirmed");
  });
});

describe("drift (ADR 0109 §6, §7): refused, never repaired, and no spare promoted", () => {
  it("stops when the primary was deleted or changed outside the installation", async () => {
    for (const change of ["deleted", "local", "renamed"] as const) {
      const w = await world();
      w.fake.inject("late", { method: "POST" });
      await w.run();
      w.fake.landLate();
      await w.run();
      const generation = await generationOf(w);
      const primary = generation.tunnels.find((t) => t.nonce === generation.primary);
      if (!primary?.id) throw new Error("no primary");
      if (change === "deleted") w.fake.deleteTunnel(primary.id);
      if (change === "local") w.fake.changeTunnel(primary.id, { config_src: "local" });
      if (change === "renamed") w.fake.changeTunnel(primary.id, { name: "renamed" });
      const before = posts(w);
      const error = await stopped(w.run());
      expect(error.kind, change).toBe("drift");
      const after = await generationOf(w);
      expect(after.primary, change).toBe(primary.nonce);
      expect(posts(w), change).toBe(before);
    }
  });

  it("stops when the ingress, or its version, was changed outside the installation, and never overwrites it", async () => {
    const w = await world();
    await w.run();
    const id = nth(w.fake.tunnels()).id;
    w.fake.setConfiguration(id, {
      ingress: [
        { hostname: "x.installer.test", service: "http://elsewhere" },
        { service: "http_status:404" },
      ],
    });
    const before = puts(w);
    expect((await stopped(w.run())).kind).toBe("drift");
    w.fake.setConfiguration(id, { ingress: [{ service: "http_status:404" }] });
    expect((await stopped(w.run())).kind).toBe("drift");
    w.fake.setConfiguration(id, {
      ingress: [{ service: "http_status:404" }],
      originRequest: { noTLSVerify: true },
    });
    expect((await stopped(w.run())).kind).toBe("drift");
    expect(puts(w)).toBe(before);
  });
});

describe("configuration writes (ADR 0109 §6): read just before, read back after", () => {
  it("reads back a write whose answer was lost: the new rules mean it took effect", async () => {
    const w = await world();
    w.fake.inject("lose-response", { method: "PUT" });
    await w.run();
    expect(puts(w)).toBe(1);
    expect((await generationOf(w)).ingress?.state).toBe("confirmed");
  });

  it("writes again when the read back still shows the old rules", async () => {
    const w = await world();
    w.fake.inject({ status: 502 }, { method: "PUT" });
    await w.run();
    expect(puts(w)).toBe(2);
    expect((await generationOf(w)).ingress).toMatchObject({
      state: "confirmed",
      rules: CLOSED_RULES,
    });
  });

  it("resolves an interrupted write on the next run, and refuses anything else as drift", async () => {
    const w = await world();
    await expect(w.run({ kill: "ingress:intended" })).rejects.toBeInstanceOf(Killed);
    expect((await generationOf(w)).ingress?.state).toBe("intended");
    await w.run();
    expect((await generationOf(w)).ingress?.state).toBe("confirmed");

    const v = await world();
    await expect(v.run({ kill: "ingress:intended" })).rejects.toBeInstanceOf(Killed);
    v.fake.setConfiguration(nth(v.fake.tunnels()).id, {
      ingress: [
        { hostname: "x.installer.test", service: "http://elsewhere" },
        { service: "http_status:404" },
      ],
    });
    expect((await stopped(v.run())).kind).toBe("drift");
  });

  it("leaves an ingress publication opened as it is: provisioning never closes or reopens it", async () => {
    const w = await world();
    await w.run();
    const store = await loadLedger(w.options);
    const generation = nth(store.ledger.generations);
    const open = [
      {
        hostname: "church.installer.test",
        service: "https://tunnel-gate:8443",
        originRequest: {
          originServerName: "church.installer.test",
          caPool: "/etc/ekklesia/ca.crt",
        },
      },
      { service: "http_status:404" },
    ];
    await writeIngress(w.client, store, { account: ACCOUNT, generation, target: open });
    const before = puts(w);
    w.lines.length = 0;
    await w.run();
    expect(puts(w)).toBe(before);
    expect(w.lines).toContain("ingress: opened at publish, as the installation wrote it");
  });
});

describe("publication (ADR 0109 §6 publish step, §9): the ingress opened, then one record per host name", () => {
  const CONNECTOR = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
  const OTHER_CONNECTOR = "1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e";
  const RECORDS = `/zones/${ZONE}/dns_records`;
  const changes = (w: World) => w.fake.requests.filter((r) => r.method !== "GET").length;
  /** A world whose tunnel is provisioned, its connector connected, the next run publishing. */
  async function provisioned(connect = true): Promise<World & { primary: string }> {
    const w = await world();
    await w.run();
    const primary = nth((await generationOf(w)).tunnels).id as string;
    w.options.phase = "publish";
    w.options.fresh = false;
    w.options.connector = CONNECTOR;
    w.lines.length = 0;
    if (connect) w.fake.connect(primary, { connector: CONNECTOR });
    return Object.assign(w, { primary });
  }
  const ingressOf = (w: World & { primary: string }) =>
    (w.fake.tunnel(w.primary).config as { ingress: unknown }).ingress;

  it("opens the ingress to the gate for each host name, then makes one proxied CNAME each, and changes nothing again", async () => {
    const w = await provisioned();
    await w.run();
    expect(ingressOf(w)).toEqual(openRules(HOSTS));
    expect(nth(openRules(HOSTS))).toEqual({
      hostname: HOST,
      service: "https://tunnel-gate:8443",
      originRequest: { originServerName: HOST, caPool: "/etc/ekklesia/ca.crt", noTLSVerify: false },
    });
    const records = w.fake.records(ZONE);
    expect(records.map((r) => [r.name, r.type, r.content, r.proxied])).toEqual(
      HOSTS.map((host) => [host, "CNAME", `${w.primary}.cfargotunnel.com`, true]),
    );
    const generation = await generationOf(w);
    expect(generation.records.map((r) => [r.hostname, r.state, r.id])).toEqual(
      HOSTS.map((host, i) => [host, "confirmed", nth(records, i).id]),
    );
    for (const record of generation.records) {
      expect(record.comment).toBe(recordComment(INSTALLATION, record.nonce));
      expect(records.find((r) => r.id === record.id)?.comment).toBe(record.comment);
    }
    expect(w.lines).toContain(`connector ${CONNECTOR}: the one connector Cloudflare lists`);
    expect(w.lines).toContain("ingress: opened, one rule per host name");
    expect(w.lines).toContain("published: 2 of 2 host names");

    // Again: everything read back, nothing changed.
    const before = changes(w);
    w.lines.length = 0;
    await w.run();
    expect(changes(w)).toBe(before);
    expect(w.lines).toContain("ingress: open, as written");
    expect(w.lines).toContain("published: 2 of 2 host names");
  });

  it("publishes nothing unless the installation's connector is the one connector Cloudflare lists (§9)", async () => {
    const absent = await provisioned(false);
    const stop = await stopped(absent.run());
    expect([stop.kind, stop.message]).toEqual([
      "connector",
      `the installation's connector (${CONNECTOR}) is not connected to Cloudflare yet: nothing is published.`,
    ]);
    expect(puts(absent)).toBe(1); // the closed ingress, when it was provisioned
    expect(absent.fake.records(ZONE)).toEqual([]);

    const replica = await provisioned();
    replica.fake.connect(replica.primary, { connector: OTHER_CONNECTOR, originIp: "198.51.100.7" });
    const refused = await stopped(replica.run());
    expect(refused.kind).toBe("replica");
    expect(refused.message).toContain(`(${OTHER_CONNECTOR})`);
    expect(refused.message).toContain("never disconnected automatically");
    expect(ingressOf(replica)).toEqual(CLOSED_RULES);
    expect(replica.fake.records(ZONE)).toEqual([]);
  });

  it("refuses any record already at a host name, of any type, before opening anything, and reports a covering wildcard", async () => {
    const w = await provisioned();
    w.fake.addRecord(ZONE, {
      name: "*.installer.test",
      type: "CNAME",
      content: "elsewhere.example",
    });
    const foreign = w.fake.addRecord(ZONE, { name: nth(HOSTS, 1), type: "TXT", content: "theirs" });
    const stop = await stopped(w.run());
    expect([stop.kind, stop.message]).toEqual([
      "exposure",
      `a TXT record already exists at ${nth(HOSTS, 1)}, which the installation did not make: it is never overwritten or adopted. Nothing more is published.`,
    ]);
    expect(w.lines).toContain(
      `wildcard *.installer.test: covers ${HOST}, which resolves through it until the installation's own record exists, and again once it is removed; it is never changed`,
    );
    expect(ingressOf(w)).toEqual(CLOSED_RULES);
    expect(w.fake.records(ZONE).map((r) => r.id)).toContain(foreign.id);
    expect(w.fake.records(ZONE)).toHaveLength(2);
  });

  it("stops part way when a record is refused, reports which host names remain, and the next run resumes", async () => {
    const w = await provisioned();
    w.fake.inject({ paging: {} }, { method: "POST", path: RECORDS });
    w.fake.inject({ status: 400, codes: [9005] }, { method: "POST", path: RECORDS });
    const stop = await stopped(w.run());
    expect(stop.kind).toBe("refused");
    expect(w.lines).toContain(`record ${HOST}: published (1 of 2)`);
    const ledger = (await readLedger(w.options.ledger)) as Ledger;
    expect(ledgerStatus(ledger, w.options)).toEqual([
      `tunnel ${w.primary}: provisioned`,
      "ingress: open",
      `record ${HOST}: published`,
      `record ${nth(HOSTS, 1)}: not published`,
      "published: 1 of 2 host names",
    ]);
    w.lines.length = 0;
    await w.run();
    expect(w.lines).toContain("published: 2 of 2 host names");
    expect(w.fake.records(ZONE)).toHaveLength(2);
    expect((await generationOf(w)).records.map((r) => r.state)).toEqual([
      "confirmed",
      "refused",
      "confirmed",
    ]);
  });

  it("binds a record whose creation answer was lost, or whose run was killed once it was made, by its comment", async () => {
    const lost = await provisioned();
    lost.fake.inject("lose-response", { method: "POST", path: RECORDS });
    await lost.run();
    expect(lost.fake.records(ZONE)).toHaveLength(2);
    expect(
      lost.fake.requests.filter((r) => r.method === "POST" && r.path.endsWith("/dns_records")),
    ).toHaveLength(2);
    expect((await generationOf(lost)).records.map((r) => r.state)).toEqual([
      "confirmed",
      "confirmed",
    ]);

    const killed = await provisioned();
    await killed
      .run({ kill: "record:answered" })
      .catch((error) => expect(error).toBeInstanceOf(Killed));
    expect(killed.fake.records(ZONE)).toHaveLength(1);
    expect(nth((await generationOf(killed)).records).state).toBe("intended");
    // Without the token, the record that may exist is never said to be absent.
    const unknown = ledgerStatus(
      (await readLedger(killed.options.ledger)) as Ledger,
      killed.options,
    );
    expect(unknown).toContain(`record ${HOST}: its creation's outcome not known yet`);
    expect(unknown.at(-1)).toBe("published: 0 of 2 host names");
    await killed.run();
    expect(killed.fake.records(ZONE)).toHaveLength(2);
    expect((await generationOf(killed)).records.map((r) => r.state)).toEqual([
      "confirmed",
      "confirmed",
    ]);

    // Killed once the record's id was recorded: it is public, so published, before it is read back.
    const made = await provisioned();
    await made
      .run({ kill: "record:created" })
      .catch((error) => expect(error).toBeInstanceOf(Killed));
    expect(ledgerStatus((await readLedger(made.options.ledger)) as Ledger, made.options)).toEqual([
      `tunnel ${made.primary}: provisioned`,
      "ingress: open",
      `record ${HOST}: published`,
      `record ${nth(HOSTS, 1)}: not published`,
      "published: 1 of 2 host names",
    ]);
    await made.run();
    expect(made.fake.records(ZONE)).toHaveLength(2);
    expect((await generationOf(made)).records.map((r) => r.state)).toEqual([
      "confirmed",
      "confirmed",
    ]);
  });

  it("stops on a record changed or deleted outside the installation, repairing nothing (drift)", async () => {
    const w = await provisioned();
    await w.run();
    const first = nth(w.fake.records(ZONE));
    const second = nth(w.fake.records(ZONE), 1);
    w.fake.changeRecord(ZONE, first.id, { proxied: false });
    const changed = await stopped(w.run());
    expect(changed.kind).toBe("drift");
    w.fake.changeRecord(ZONE, first.id, { proxied: true });
    w.fake.deleteRecord(ZONE, second.id);
    const before = changes(w);
    const deleted = await stopped(w.run());
    expect(deleted.kind).toBe("drift");
    expect(deleted.message).toContain(
      `at ${nth(HOSTS, 1)} is gone or no longer as the installation made it`,
    );
    expect(changes(w)).toBe(before);
  });

  it("says what the ledger records with no token and no remote call (status)", async () => {
    const w = await provisioned();
    const ledger = (await readLedger(w.options.ledger)) as Ledger;
    expect(ledgerStatus(ledger, w.options)).toEqual([
      `tunnel ${w.primary}: provisioned`,
      "ingress: closed",
      `record ${HOST}: not published`,
      `record ${nth(HOSTS, 1)}: not published`,
      "published: 0 of 2 host names",
    ]);
    // This generation recorded, no tunnel of it confirmed: positive evidence that nothing is routed.
    const unconfirmed = structuredClone(ledger);
    Object.assign(nth(unconfirmed.generations), { primary: null });
    expect(ledgerStatus(unconfirmed, w.options)).toEqual(["tunnel: not provisioned"]);
  });

  it("never reads a missing ledger, or one without this generation, as nothing made (status)", async () => {
    const w = await provisioned();
    const ledger = (await readLedger(w.options.ledger)) as Ledger;
    const statusOf = (value: Ledger | null, generation: number) => {
      try {
        return ledgerStatus(value, { generation, hostnames: HOSTS });
      } catch (error) {
        expect(error).toBeInstanceOf(Stop);
        return `stopped (${(error as Stop).kind}): ${(error as Stop).message}`;
      }
    };
    expect(statusOf(null, 1)).toBe(
      "stopped (ledger): the tunnel's Cloudflare ledger is missing, so what was made at Cloudflare is not known: a missing ledger is lost state, not proof that nothing was made.",
    );
    // The journal names a generation the ledger has not recorded yet, or an earlier one.
    expect(statusOf(ledger, 2)).toBe(
      "stopped (ledger): the ledger records generation 1 last, not generation 2, the journal's, so what this generation made at Cloudflare is not known.",
    );
    const later = structuredClone(ledger);
    Object.assign(nth(later.generations), { generation: 3 });
    expect(statusOf(later, 2)).toBe(
      "stopped (ledger): the ledger records generation 3 last, not generation 2, the journal's, so what this generation made at Cloudflare is not known.",
    );
    expect(statusOf({ ...ledger, generations: [] }, 1)).toBe(
      "stopped (ledger): the ledger records no generation, not generation 1, the journal's, so what this generation made at Cloudflare is not known.",
    );
  });

  it("stops the status phase, status 1, on a missing ledger and on another generation, apart from a damaged one", async () => {
    const w = await provisioned();
    const script = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
      "deploy",
      "scripts",
      "cloudflare-tunnel.mjs",
    );
    const status = async (generation: string) => {
      const argv = ["status", "--installation", INSTALLATION, "--account", ACCOUNT];
      argv.push("--zone", ZONE, "--generation", generation, "--ledger", w.options.ledger);
      try {
        const { stdout } = await promisify(execFile)(
          process.execPath,
          [script, ...argv, "--", ...HOSTS],
          { env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } },
        );
        return { code: 0, stdout };
      } catch (error) {
        const failure = error as { code?: number; stdout?: string };
        return { code: failure.code ?? -1, stdout: failure.stdout ?? "" };
      }
    };
    expect(await status("1")).toEqual({
      code: 0,
      stdout: `tunnel ${w.primary}: provisioned\ningress: closed\nrecord ${HOST}: not published\nrecord ${nth(HOSTS, 1)}: not published\npublished: 0 of 2 host names\n`,
    });
    const mismatch = await status("2");
    expect(mismatch.code).toBe(1);
    expect(mismatch.stdout).toBe(
      "stopped (ledger): the ledger records generation 1 last, not generation 2, the journal's, so what this generation made at Cloudflare is not known.\n",
    );
    await writeFile(w.options.ledger, "{");
    const damaged = await status("1");
    expect(damaged.code).toBe(1);
    expect(damaged.stdout).toBe(
      "stopped (ledger): the tunnel's Cloudflare ledger is damaged or not this installation's (the ledger is not JSON).\n",
    );
    await rm(w.options.ledger);
    const missing = await status("1");
    expect(missing.code).toBe(1);
    expect(missing.stdout).toBe(
      "stopped (ledger): the tunnel's Cloudflare ledger is missing, so what was made at Cloudflare is not known: a missing ledger is lost state, not proof that nothing was made.\n",
    );
  });
});

describe("removal (ADR 0109 §8): unpublished, then the tunnels deleted, reported in §1's groups", () => {
  const CONNECTOR = "1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d";
  const RECORDS = `/zones/${ZONE}/dns_records`;

  /** A published world, its connector then gone (the installer stopped it), ready for removal. */
  async function published(): Promise<World & { primary: string }> {
    const w = await world();
    await w.run();
    const primary = nth((await generationOf(w)).tunnels).id as string;
    Object.assign(w.options, {
      phase: "publish",
      fresh: false,
      connector: CONNECTOR,
      staging: null,
    });
    w.fake.connect(primary, { connector: CONNECTOR });
    await w.run();
    w.fake.disconnect(primary);
    w.options.connector = null;
    w.lines.length = 0;
    return Object.assign(w, { primary });
  }

  /**
   * One removal phase, with a clock that moves only when the phase waits. `kill` names the fault point
   * that kills it, or is called at every fault point.
   */
  async function phase(
    w: World,
    name: "unpublish" | "remove",
    kill?: string | ((point: string) => void),
  ) {
    let clock = 0;
    let waits = 0;
    w.options.phase = name;
    await runPhase(w.options, w.client, {
      say: (line) => w.lines.push(line),
      sleep: async (ms) => {
        waits += 1;
        clock += ms;
      },
      now: () => clock,
      fault: (point) => {
        if (typeof kill === "function") kill(point);
        else if (point === kill) throw new Killed(point);
      },
    });
    return waits;
  }
  const deletes = (w: World) => w.fake.requests.filter((r) => r.method === "DELETE").length;
  const states = async (w: World) => {
    const generation = await generationOf(w);
    return [...generation.tunnels, ...generation.records].map((a) => a.state);
  };

  it("closes the ingress, deletes each record, then the tunnel, and changes nothing when run again", async () => {
    const w = await published();
    const name = nth((await generationOf(w)).tunnels).name;
    expect(inventory(await w.ledger())).toEqual([
      `account ${ACCOUNT}`,
      `zone ${ZONE}`,
      `tunnel name ${name}`,
      expect.stringMatching(
        /^generation 1: tunnel [0-9a-f-]{36} ekklesia-.* \(primary, confirmed\)$/u,
      ),
      expect.stringMatching(
        new RegExp(`^generation 1: record [0-9a-f]{32} ${HOST} \\(confirmed\\)$`, "u"),
      ),
      expect.stringMatching(
        /^generation 1: record [0-9a-f]{32} storage\.church\.installer\.test \(confirmed\)$/u,
      ),
    ]);
    await phase(w, "unpublish");
    expect(w.fake.tunnel(w.primary).config).toEqual({ ingress: [{ service: "http_status:404" }] });
    expect(w.fake.records(ZONE)).toEqual([]);
    expect(w.fake.tunnel(w.primary).deleted_at).toBeNull();
    expect(w.lines).toContain(
      `ingress of tunnel ${w.primary} ${nth((await generationOf(w)).tunnels).name}: closed, the catch-all rule alone`,
    );
    await phase(w, "remove");
    expect(w.fake.tunnel(w.primary).deleted_at).not.toBeNull();
    expect(await states(w)).toEqual(["removed", "removed", "removed"]);
    expect(w.lines).toContain("connectors: none connected");
    expect(w.lines.at(-1)).toBe(
      "removal: complete, everything the installation made at Cloudflare is confirmed removed",
    );
    expect(inventory(await w.ledger())).toEqual([
      `account ${ACCOUNT}`,
      `zone ${ZONE}`,
      `tunnel name ${name}`,
      "nothing left at Cloudflare that the installation made",
    ]);
    // Again: nothing to delete or write, and still complete.
    const before = w.fake.requests.filter((r) => r.method !== "GET").length;
    await phase(w, "unpublish");
    await phase(w, "remove");
    expect(w.fake.requests.filter((r) => r.method !== "GET").length).toBe(before);
    expect(w.lines.at(-1)).toMatch(/^removal: complete/u);
  });

  it("deletes no tunnel while a connector is listed, after a bounded wait, and never disconnects it", async () => {
    const w = await published();
    await phase(w, "unpublish");
    w.fake.connect(w.primary, { connector: CONNECTOR });
    const before = deletes(w);
    const error = await stopped(phase(w, "remove"));
    expect(error.kind).toBe("connectors");
    expect(error.message).toContain(`${CONNECTOR} on tunnel ${w.primary}`);
    expect(error.message).toContain("none is ever disconnected by the installation");
    expect(w.fake.tunnel(w.primary).deleted_at).toBeNull();
    expect(deletes(w)).toBe(before);
    expect(w.fake.tunnel(w.primary).connectors.size).toBe(1);
    // A connector that goes within the wait: the tunnel is deleted.
    let polls = 0;
    w.options.phase = "remove";
    await runPhase(w.options, w.client, {
      say: (line) => w.lines.push(line),
      sleep: async () => {
        polls += 1;
        if (polls === 2) w.fake.disconnect(w.primary);
      },
      now: () => polls * CONNECTORS_POLL_MS,
    });
    expect(polls).toBeLessThan(CONNECTORS_GONE_WAIT_MS / CONNECTORS_POLL_MS);
    expect(w.fake.tunnel(w.primary).deleted_at).not.toBeNull();
  });

  it("leaves a resource changed outside the installation, removes the rest, and reports removal incomplete", async () => {
    const w = await published();
    const [first, second] = [nth(w.fake.records(ZONE)), nth(w.fake.records(ZONE), 1)];
    w.fake.changeRecord(ZONE, first.id, { content: "elsewhere.example" });
    await phase(w, "unpublish");
    expect(w.fake.records(ZONE).map((r) => r.id)).toEqual([first.id]);
    expect(w.lines).toContain(
      `remains: record ${first.id} at ${HOST}: no longer as the installation made it (drift), so it was not deleted`,
    );
    expect(w.fake.records(ZONE).some((r) => r.id === second.id)).toBe(false);
    const error = await stopped(phase(w, "remove"));
    expect(error.kind).toBe("incomplete");
    expect(w.fake.tunnel(w.primary).deleted_at).not.toBeNull();
    expect(nth(w.fake.records(ZONE)).content).toBe("elsewhere.example");
    // Put back as the installation made it, the record is reconciled on a retry, the primary it points
    // at already gone: only the ingress is skipped for a removed primary, never its records.
    w.fake.changeRecord(ZONE, first.id, { content: `${w.primary}.cfargotunnel.com` });
    await phase(w, "unpublish");
    expect(w.fake.records(ZONE)).toEqual([]);
    await phase(w, "remove");
    expect(await states(w)).toEqual(["removed", "removed", "removed"]);
    expect(w.lines.at(-1)).toMatch(/^removal: complete/u);
  });

  it("looks a record attempt up again on a retry after its primary is gone, and deletes it once it lands", async () => {
    const w = await published();
    const ledger = await w.ledger();
    const nonce = "abcdefabcdefabcdefabcdefabcdef12";
    const hostname = `late.${HOST}`;
    const comment = recordComment(INSTALLATION, nonce);
    nth(ledger.generations).records.push({
      nonce,
      hostname,
      comment,
      intended: new Date(Date.now() - 60_000).toISOString(),
      state: "unresolved",
      id: null,
    });
    await writeLedger(w.options.ledger, ledger);
    await phase(w, "unpublish");
    expect(w.lines).toContain(
      `unresolved: record (no id) at ${hostname} (comment ${comment}), which may still exist or appear later`,
    );
    const error = await stopped(phase(w, "remove"));
    expect(error.kind).toBe("incomplete");
    expect(w.fake.tunnel(w.primary).deleted_at).not.toBeNull();
    expect(nth((await generationOf(w)).tunnels).state).toBe("removed");
    // It lands after the primary was deleted: the next run still finds it by its comment, and deletes it.
    const late = w.fake.addRecord(ZONE, {
      name: hostname,
      type: "CNAME",
      content: `${w.primary}.cfargotunnel.com`,
      proxied: true,
      comment,
    });
    w.lines.length = 0;
    await phase(w, "unpublish");
    expect(w.fake.records(ZONE).some((r) => r.id === late.id)).toBe(false);
    expect(w.lines).toContain(`record ${late.id} at ${hostname}: deleted`);
    await phase(w, "remove");
    expect(w.lines.at(-1)).toMatch(/^removal: complete/u);
    expect(inventory(await w.ledger())).toContain(
      "nothing left at Cloudflare that the installation made",
    );
  });

  it("keeps a primary whose ingress drifted, removes everything else, and stays incomplete until it is resolved", async () => {
    const w = await published();
    const name = nth((await generationOf(w)).tunnels).name;
    // A spare whose creation landed late: unrelated to the drift, it is still removed.
    const ledger = await w.ledger();
    const nonce = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";
    const spareName = tunnelName(INSTALLATION, nonce);
    nth(ledger.generations).tunnels.push({
      nonce,
      name: spareName,
      intended: new Date(Date.now() - 60_000).toISOString(),
      state: "unresolved",
      id: null,
    });
    await writeLedger(w.options.ledger, ledger);
    const spare = w.fake.addTunnel({ account: ACCOUNT, name: spareName });
    const changed = {
      ingress: [
        { hostname: "elsewhere.installer.test", service: "http://192.0.2.20:80" },
        { service: "http_status:404" },
      ],
    };
    w.fake.setConfiguration(w.primary, changed);
    await phase(w, "unpublish");
    expect(w.lines).toContain(`ingress of tunnel ${w.primary} ${name}: left as it is (drift)`);
    expect(w.lines).toContain(
      `remains: ingress of tunnel ${w.primary} ${name}: the tunnel's ingress is not what the installation last wrote: drift, which is never overwritten. The tunnel is kept, not deleted.`,
    );
    expect(w.fake.records(ZONE)).toEqual([]);
    const error = await stopped(phase(w, "remove"));
    expect(error.kind).toBe("incomplete");
    expect(w.fake.tunnel(w.primary).deleted_at).toBeNull();
    expect(w.fake.tunnel(w.primary).config).toEqual(changed);
    expect(w.fake.tunnel(spare.id).deleted_at).not.toBeNull();
    expect(w.lines).toContain(
      `remains: tunnel ${w.primary} ${name}: its ingress was not confirmed closed (drift, reported when the routes were closed), so it was not deleted`,
    );
    expect(inventory(await w.ledger())).toEqual([
      `account ${ACCOUNT}`,
      `zone ${ZONE}`,
      `tunnel name ${name}`,
      `generation 1: tunnel ${w.primary} ${name} (primary, confirmed)`,
    ]);
    // Run again, nothing changed: still kept, still incomplete, nothing deleted or written.
    const before = w.fake.requests.filter((r) => r.method !== "GET").length;
    await phase(w, "unpublish");
    expect((await stopped(phase(w, "remove"))).kind).toBe("incomplete");
    expect(w.fake.requests.filter((r) => r.method !== "GET").length).toBe(before);
    // Resolved by whoever looks after the account, the tunnel deleted there: the next run completes.
    w.fake.deleteTunnel(w.primary);
    await phase(w, "unpublish");
    await phase(w, "remove");
    expect(w.lines).toContain(`tunnel ${w.primary} ${name}: already gone`);
    expect(w.lines.at(-1)).toMatch(/^removal: complete/u);
  });

  it("checks a resource again before every retried deletion, and leaves one that changed between attempts", async () => {
    // A record: its deletion's answer is ambiguous (502, not applied), and it is changed before the
    // retry. The retry reads it as drift and leaves it; the other record is deleted.
    const records = await published();
    const [first, second] = [nth(records.fake.records(ZONE)), nth(records.fake.records(ZONE), 1)];
    records.fake.inject({ status: 502 }, { method: "DELETE", path: `${RECORDS}/${first.id}` });
    let changed = false;
    await phase(records, "unpublish", (point) => {
      if (point === "record-delete:answered" && !changed) {
        changed = true;
        records.fake.changeRecord(ZONE, first.id, { content: "elsewhere.example" });
      }
    });
    expect(changed).toBe(true);
    expect(records.fake.records(ZONE).map((r) => r.id)).toEqual([first.id]);
    expect(nth(records.fake.records(ZONE)).content).toBe("elsewhere.example");
    expect(records.fake.records(ZONE).some((r) => r.id === second.id)).toBe(false);
    expect(records.lines).toContain(
      `remains: record ${first.id} at ${HOST}: no longer as the installation made it (drift), so it was not deleted`,
    );
    const deletesOfFirst = records.fake.requests.filter(
      (r) => r.method === "DELETE" && r.path.endsWith(first.id),
    );
    expect(deletesOfFirst).toHaveLength(1);

    // The primary: its deletion's answer is ambiguous, and its ingress is changed before the retry.
    const tunnel = await published();
    const name = nth((await generationOf(tunnel)).tunnels).name;
    await phase(tunnel, "unpublish");
    tunnel.fake.inject(
      { status: 502 },
      { method: "DELETE", path: `/accounts/${ACCOUNT}/cfd_tunnel/${tunnel.primary}` },
    );
    let opened = false;
    const error = await stopped(
      phase(tunnel, "remove", (point) => {
        if (point === "tunnel-delete:answered" && !opened) {
          opened = true;
          tunnel.fake.setConfiguration(tunnel.primary, {
            ingress: [
              { hostname: "elsewhere.installer.test", service: "http://192.0.2.20:80" },
              { service: "http_status:404" },
            ],
          });
        }
      }),
    );
    expect(opened).toBe(true);
    expect(error.kind).toBe("incomplete");
    expect(tunnel.fake.tunnel(tunnel.primary).deleted_at).toBeNull();
    expect(tunnel.lines).toContain(
      `remains: tunnel ${tunnel.primary} ${name}: its ingress is no longer the closed one the installation wrote (drift), so it was not deleted`,
    );
    expect(
      tunnel.fake.requests.filter((r) => r.method === "DELETE" && r.path.endsWith(tunnel.primary)),
    ).toHaveLength(1);

    // A tunnel renamed between attempts: the same.
    const renamed = await published();
    await phase(renamed, "unpublish");
    renamed.fake.inject(
      { status: 502 },
      { method: "DELETE", path: `/accounts/${ACCOUNT}/cfd_tunnel/${renamed.primary}` },
    );
    let moved = false;
    await stopped(
      phase(renamed, "remove", (point) => {
        if (point === "tunnel-delete:answered" && !moved) {
          moved = true;
          renamed.fake.changeTunnel(renamed.primary, { name: "renamed" });
        }
      }),
    );
    expect(renamed.fake.tunnel(renamed.primary).deleted_at).toBeNull();
    expect(renamed.lines).toContainEqual(
      expect.stringMatching(
        /no longer as the installation made it \(drift\), so it was not deleted$/u,
      ),
    );
  });

  it("keeps a primary whose ingress changed after the routes were closed", async () => {
    const w = await published();
    const name = nth((await generationOf(w)).tunnels).name;
    await phase(w, "unpublish");
    // The same closed rules written again outside the installation: a new version, so drift.
    w.fake.setConfiguration(w.primary, { ingress: [{ service: "http_status:404" }] });
    const error = await stopped(phase(w, "remove"));
    expect(error.kind).toBe("incomplete");
    expect(w.fake.tunnel(w.primary).deleted_at).toBeNull();
    expect(w.lines).toContain(
      `remains: tunnel ${w.primary} ${name}: its ingress is no longer the closed one the installation wrote (drift), so it was not deleted`,
    );
  });

  it("reads a deletion whose answer was lost back by id, and converges after a kill", async () => {
    const lost = await published();
    lost.fake.inject("lose-response", { method: "DELETE", path: new RegExp(`^${RECORDS}/`, "u") });
    await phase(lost, "unpublish");
    expect(lost.fake.records(ZONE)).toEqual([]);
    expect((await generationOf(lost)).records.map((r) => r.state)).toEqual(["removed", "removed"]);

    const killed = await published();
    await phase(killed, "unpublish", "record-delete:answered").catch((error) =>
      expect(error).toBeInstanceOf(Killed),
    );
    expect(killed.fake.records(ZONE)).toHaveLength(1);
    await phase(killed, "unpublish");
    expect(killed.fake.records(ZONE)).toEqual([]);
    await phase(killed, "remove", "tunnel-delete:answered").catch((error) =>
      expect(error).toBeInstanceOf(Killed),
    );
    expect(killed.fake.tunnel(killed.primary).deleted_at).not.toBeNull();
    await phase(killed, "remove");
    expect(await states(killed)).toEqual(["removed", "removed", "removed"]);
    expect(killed.lines).toContain(
      `tunnel ${killed.primary} ${nth((await generationOf(killed)).tunnels).name}: already gone`,
    );
  });

  it("keeps an unresolved attempt reported, and removes the tunnel once it lands after removal", async () => {
    const w = await published();
    const ledger = await w.ledger();
    const generation = nth(ledger.generations);
    const nonce = "fedcba9876543210fedcba9876543210";
    const name = tunnelName(INSTALLATION, nonce);
    generation.tunnels.push({
      nonce,
      name,
      intended: new Date(Date.now() - 60_000).toISOString(),
      state: "unresolved",
      id: null,
    });
    await writeLedger(w.options.ledger, ledger);
    await phase(w, "unpublish");
    const error = await stopped(phase(w, "remove"));
    expect(error.kind).toBe("incomplete");
    expect(w.lines).toContain(
      `unresolved: tunnel attempt ${name}, which may still exist or appear later`,
    );
    expect(inventory(await w.ledger())).toContain(
      `generation 1: tunnel attempt ${name} (unresolved: search for that name)`,
    );
    // It lands late, after removal: the next run finds it, binds it and deletes it.
    const late = w.fake.addTunnel({ account: ACCOUNT, name });
    await phase(w, "remove");
    expect(w.fake.tunnel(late.id).deleted_at).not.toBeNull();
    expect(w.lines.at(-1)).toMatch(/^removal: complete/u);
  });

  it("makes a new generation only once every earlier one is taken down, and names its tunnel then", async () => {
    const w = await published();
    const first = nth((await generationOf(w)).tunnels).name;
    const provision = async () => {
      Object.assign(w.options, {
        phase: "provision",
        generation: 2,
        staging: path.dirname(w.options.ledger),
      });
      await w.run();
    };
    // Earlier tunnel and records still there: nothing is made, and the ledger keeps one generation.
    const before = posts(w);
    const error = await stopped(provision());
    expect(error.kind).toBe("earlier");
    expect(error.message).toContain("3 resource(s)");
    expect(posts(w)).toBe(before);
    expect((await w.ledger()).generations).toHaveLength(1);
    // Taken down, the second generation gets its own primary; the first stays recorded, removed.
    await phase(w, "unpublish");
    await phase(w, "remove");
    await provision();
    const ledger = await w.ledger();
    expect(ledger.generations.map((g) => g.generation)).toEqual([1, 2]);
    const second = nth(nth(ledger.generations, 1).tunnels);
    expect(second.name).not.toBe(first);
    expect(second.state).toBe("confirmed");
    expect(inventory(ledger)).toEqual([
      `account ${ACCOUNT}`,
      `zone ${ZONE}`,
      `tunnel name ${second.name}`,
      `generation 2: tunnel ${second.id} ${second.name} (primary, confirmed)`,
    ]);
  });

  it("parses the removal phases, which take no connector, staging or --new", () => {
    const base = [
      "--installation",
      INSTALLATION,
      "--account",
      ACCOUNT,
      "--zone",
      ZONE,
      "--generation",
      "1",
      "--ledger",
      "/cloudflare/ledger",
    ];
    for (const name of ["unpublish", "remove", "inventory"]) {
      expect(parseArguments([name, ...base, "--", HOST])?.phase).toBe(name);
      expect(parseArguments([name, ...base, "--new", "--", HOST])).toBeNull();
      expect(parseArguments([name, ...base, "--connector", CONNECTOR, "--", HOST])).toBeNull();
    }
  });
});

describe("the ledger (ADR 0109 §5): exactly its format, written atomically, failing closed", () => {
  function ledger(): Ledger {
    const value = emptyLedger({ installation: INSTALLATION, account: ACCOUNT, zone: ZONE });
    const nonce = "0123456789abcdef0123456789abcdef";
    value.generations.push({
      generation: 1,
      primary: nonce,
      tunnels: [
        {
          nonce,
          name: tunnelName(INSTALLATION, nonce),
          intended: "2026-12-15T12:00:00.000Z",
          state: "confirmed",
          id: "11111111-2222-4333-8444-555555555555",
        },
      ],
      ingress: {
        state: "confirmed",
        rules: [{ service: "http_status:404" }],
        previous: null,
        version: 1,
      },
      records: [
        {
          nonce: "fedcba9876543210fedcba9876543210",
          hostname: "church.installer.test",
          comment: recordComment(INSTALLATION, "fedcba9876543210fedcba9876543210"),
          intended: "2026-12-15T12:01:00.000Z",
          state: "intended",
          id: null,
        },
      ],
    });
    return value;
  }

  it("round-trips, mode 600, leaving no temporary file", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-ledger-"));
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const file = path.join(directory, "ledger");
    await writeLedger(file, ledger());
    expect(
      await readLedger(file, { installation: INSTALLATION, account: ACCOUNT, zone: ZONE }),
    ).toEqual(ledger());
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readdir(directory)).toEqual(["ledger"]);
    expect(recordComment(INSTALLATION, "fedcba9876543210fedcba9876543210")).toHaveLength(78);
  });

  it("refuses anything but exactly its format", () => {
    const cases: [string, (l: Ledger) => void][] = [
      ["an unknown key", (l) => Object.assign(l, { extra: 1 })],
      ["another version", (l) => Object.assign(l, { version: 2 })],
      [
        "a name not the attempt's",
        (l) => Object.assign(nth(nth(l.generations).tunnels), { name: "other" }),
      ],
      [
        "a confirmed attempt with no id",
        (l) => Object.assign(nth(nth(l.generations).tunnels), { id: null }),
      ],
      [
        "an intended attempt with an id",
        (l) => Object.assign(nth(nth(l.generations).records), { id: "a".repeat(32) }),
      ],
      [
        "a primary that is not confirmed",
        (l) => Object.assign(nth(nth(l.generations).tunnels), { state: "unresolved" }),
      ],
      [
        "a state it does not know",
        (l) => Object.assign(nth(nth(l.generations).tunnels), { state: "adopted" }),
      ],
      [
        "a repeated nonce",
        (l) => {
          const nonce = nth(nth(l.generations).tunnels).nonce;
          Object.assign(nth(nth(l.generations).records), {
            nonce,
            comment: recordComment(INSTALLATION, nonce),
          });
        },
      ],
      [
        "generations out of order",
        (l) => l.generations.push({ ...structuredClone(nth(l.generations)), generation: 1 }),
      ],
      ["a token-like key", (l) => Object.assign(nth(l.generations), { token: "x" })],
      [
        "a record with no primary",
        (l) => Object.assign(nth(l.generations), { primary: null, ingress: null }),
      ],
    ];
    for (const [name, damage] of cases) {
      const value = ledger();
      damage(value);
      expect(() => validateLedger(value), name).toThrow();
    }
    expect(() =>
      validateLedger(ledger(), { installation: "11111111-2222-3333-4444-555555555555" }),
    ).toThrow();
    // No primary yet, and so no record: valid.
    const unselected = ledger();
    Object.assign(nth(unselected.generations), { primary: null, ingress: null, records: [] });
    expect(validateLedger(unselected)).toBe(unselected);
  });

  it("fails closed on a damaged, oversized or linked ledger, and stops before any remote change", async () => {
    const w = await world();
    const damage: [string, () => Promise<void>][] = [
      ["damaged", () => writeFile(w.options.ledger, "{not json")],
      ["oversized", () => writeFile(w.options.ledger, " ".repeat(300_000))],
      [
        "linked",
        async () => {
          const target = `${w.options.ledger}.target`;
          await writeLedger(
            target,
            emptyLedger({ installation: INSTALLATION, account: ACCOUNT, zone: ZONE }),
          );
          await symlink(target, w.options.ledger);
        },
      ],
      [
        "another installation's",
        () =>
          writeLedger(
            w.options.ledger,
            emptyLedger({
              installation: "11111111-2222-3333-4444-555555555555",
              account: ACCOUNT,
              zone: ZONE,
            }),
          ),
      ],
    ];
    for (const [name, make] of damage) {
      await rm(w.options.ledger, { force: true });
      await make();
      const error = await stopped(w.run());
      expect(error.kind, name).toBe("ledger");
      expect(posts(w) + puts(w), name).toBe(0);
    }
    await rm(w.options.ledger, { force: true });
    const missing = await stopped(
      runPhase({ ...w.options, fresh: false }, w.client, { say: () => {} }),
    );
    expect(missing.message).toBe(
      "the tunnel's Cloudflare ledger is missing: nothing is changed at Cloudflare.",
    );
  });

  it("refuses a staging directory others can read", async () => {
    const w = await world();
    await chmod(w.options.staging ?? "", 0o755);
    const error = await stopped(w.run());
    expect(error.message).toBe("the staging directory is not a directory of its owner's alone.");
  });
});

describe("the client's arguments", () => {
  const base = [
    "provision",
    "--installation",
    INSTALLATION,
    "--account",
    ACCOUNT,
    "--zone",
    ZONE,
    "--generation",
    "1",
    "--ledger",
    "/etc/ekklesia/x/tunnel/cloudflare/ledger",
    "--staging",
    "/etc/ekklesia/x/tunnel/cloudflare/staging",
    "--",
    ...HOSTS,
  ];

  it("takes exactly its options, absolute paths, canonical and distinct host names", () => {
    expect(parseArguments(base)).toMatchObject({
      phase: "provision",
      generation: 1,
      hostnames: HOSTS,
      fresh: false,
    });
    expect(parseArguments([...base.slice(0, 1), "--new", ...base.slice(1)])?.fresh).toBe(true);
    const bad: string[][] = [
      ["destroy", ...base.slice(1)],
      base.map((a) => (a === "1" ? "0" : a)),
      base.map((a) => (a.startsWith("/etc") ? a.slice(1) : a)),
      [...base, HOST],
      [...base.slice(0, -1), "Church.installer.test"],
      base.filter((_a, i) => i !== 11 && i !== 12),
      [...base.slice(0, 1), "--other", "x", ...base.slice(1)],
    ];
    for (const argv of bad) expect(parseArguments(argv), argv.join(" ")).toBeNull();
  });

  it("takes the connector's id for publish alone, and --new for provision alone", () => {
    const connector = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    const publish = ["publish", ...base.slice(1, 11), "--connector", connector, ...base.slice(13)];
    expect(parseArguments(publish)).toMatchObject({
      phase: "publish",
      connector,
      hostnames: HOSTS,
    });
    const status = ["status", ...base.slice(1, 11), ...base.slice(13)];
    expect(parseArguments(status)).toMatchObject({ phase: "status", connector: null });
    const bad: string[][] = [
      publish.filter((a) => a !== "--connector" && a !== connector),
      publish.map((a) => (a === connector ? "not-a-connector" : a)),
      [...base.slice(0, 1), "--connector", connector, ...base.slice(1)],
      [...status.slice(0, 1), "--connector", connector, ...status.slice(1)],
      [...publish.slice(0, 1), "--new", ...publish.slice(1)],
      [...status.slice(0, 1), "--new", ...status.slice(1)],
    ];
    for (const argv of bad) expect(parseArguments(argv), argv.join(" ")).toBeNull();
  });

  it("takes no host name for verify alone", () => {
    const verify = ["verify", ...base.slice(1, 11)];
    expect(parseArguments(verify)).toMatchObject({ phase: "verify", hostnames: [] });
    expect(parseArguments([...verify, "--", HOST])).toBeNull();
    expect(parseArguments(["status", ...base.slice(1, 11)])).toBeNull();
  });
});

describe("a recovery state (ADR 0123 §2, §3): the ledger verified, with no token and no remote call", () => {
  const script = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "deploy",
    "scripts",
    "cloudflare-tunnel.mjs",
  );
  /** The client's verify phase, as a backup or a takeover runs it: its status and its line. */
  async function verify(
    ledger: string,
    { generation = "1", installation = INSTALLATION, account = ACCOUNT, zone = ZONE } = {},
  ) {
    const argv = ["verify", "--installation", installation, "--account", account, "--zone", zone];
    argv.push("--generation", generation, "--ledger", ledger);
    try {
      const { stdout } = await promisify(execFile)(process.execPath, [script, ...argv], {
        env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
      });
      return { code: 0, stdout };
    } catch (error) {
      const failure = error as { code?: number; stdout?: string };
      return { code: failure.code ?? -1, stdout: failure.stdout ?? "" };
    }
  }

  it("takes a ledger recording the journal's generation, or the one before it, and nothing else", async () => {
    const w = await world();
    await w.run();
    const ledger = await w.ledger();
    expect(verifyLedger(ledger, { generation: 1 })).toEqual([
      "ledger: this installation's, its latest generation 1, the journal's 1",
    ]);
    // tunnel-provision bound generation 2 in the journal, and was stopped before recording it here.
    expect(verifyLedger(ledger, { generation: 2 })).toEqual([
      "ledger: this installation's, its latest generation 1, the journal's 2",
    ]);
    const refused = (value: Ledger | null, generation: number) => {
      try {
        verifyLedger(value, { generation });
      } catch (error) {
        expect(error).toBeInstanceOf(Stop);
        expect((error as Stop).kind).toBe("ledger");
        return (error as Stop).message;
      }
      throw new Error("not refused");
    };
    expect(refused(null, 1)).toBe(
      "the tunnel's Cloudflare ledger is missing: a missing ledger is lost state, not proof that nothing was made.",
    );
    expect(refused(ledger, 3)).toBe(
      "the ledger records generation 1 last, not the journal's generation 3 or the one before it.",
    );
    const later = structuredClone(ledger);
    Object.assign(nth(later.generations), { generation: 2 });
    expect(refused(later, 1)).toBe(
      "the ledger records generation 2 last, not the journal's generation 1 or the one before it.",
    );
    expect(refused({ ...ledger, generations: [] }, 1)).toBe(
      "the ledger records no generation, not the journal's generation 1 or the one before it.",
    );
  });

  it("stops, status 1, on a missing, malformed or mismatched ledger, reading nothing at Cloudflare", async () => {
    const w = await world();
    await w.run();
    const requests = w.fake.requests.length;
    expect(await verify(w.options.ledger)).toEqual({
      code: 0,
      stdout: "ledger: this installation's, its latest generation 1, the journal's 1\n",
    });
    const stopped = (reason: string) => ({ code: 1, stdout: `stopped (ledger): ${reason}\n` });
    const foreign = "the tunnel's Cloudflare ledger is damaged or not this installation's";
    expect(await verify(w.options.ledger, { generation: "3" })).toEqual(
      stopped(
        "the ledger records generation 1 last, not the journal's generation 3 or the one before it.",
      ),
    );
    expect(
      await verify(w.options.ledger, { installation: "11111111-2222-4333-8444-555555555555" }),
    ).toEqual(stopped(`${foreign} (the ledger's installation).`));
    expect(await verify(w.options.ledger, { account: OTHER_ACCOUNT })).toEqual(
      stopped(`${foreign} (the ledger's account).`),
    );
    expect(await verify(w.options.ledger, { zone: OTHER_ZONE })).toEqual(
      stopped(`${foreign} (the ledger's zone).`),
    );
    const content = await readFile(w.options.ledger, "utf8");
    await writeFile(w.options.ledger, content.slice(0, -10));
    expect(await verify(w.options.ledger)).toEqual(stopped(`${foreign} (the ledger is not JSON).`));
    await writeFile(w.options.ledger, content.replace('"format"', '"formats"'));
    expect((await verify(w.options.ledger)).code).toBe(1);
    await rm(w.options.ledger);
    expect(await verify(w.options.ledger)).toEqual(
      stopped(
        "the tunnel's Cloudflare ledger is missing: a missing ledger is lost state, not proof that nothing was made.",
      ),
    );
    expect(w.fake.requests.length).toBe(requests);
  });
});
