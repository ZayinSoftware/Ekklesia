import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  type Dns,
  type DnsAt,
  isPublicAddress,
  look,
  publicAddress,
  readWhoAsks,
  type WhoAsks,
} from "../deploy/scripts/public-names.mjs";
import { repositoryRoot } from "./release-test-support.ts";

// Whether an installation's names lead here from the internet (ADR 0135 §6), against DNS servers made
// of a list of records each.

const HERE = "203.0.113.7";
const HOSTS = ["app.gracechurch.example", "files.app.gracechurch.example"];
const PUBLIC = "192.0.2.1";
const OWN = "192.0.2.53";
const WHO: readonly WhoAsks[] = [
  { name: "me.one.example", server: "192.0.2.61", type: "A" },
  { name: "me.two.example", server: "192.0.2.62", type: "TXT" },
];

/** What a DNS server knows, `<type> <name>`. One that is not among them, and a `null`, never answers. */
type World = Record<string, Record<string, string[] | null>>;

const world = (changes: World = {}): World => ({
  "192.0.2.61": { "A me.one.example": [HERE] },
  "192.0.2.62": { "TXT me.two.example": [HERE] },
  [OWN]: { [`A ${HOSTS[0]}`]: [HERE], [`A ${HOSTS[1]}`]: [HERE] },
  [PUBLIC]: {
    "A ns.gracechurch.example": [OWN],
    "NS gracechurch.example": ["ns.gracechurch.example"],
  },
  ...changes,
});

const dnsOf =
  (servers: World): DnsAt =>
  (addresses) => {
    const known = addresses.map((address) => servers[address]).find(Boolean);
    const answer = async (type: string, name: string): Promise<string[]> => {
      const found = known?.[`${type} ${name}`];
      if (!known || found === null)
        throw Object.assign(new Error("no answer"), { code: "ETIMEOUT" });
      if (!found) throw Object.assign(new Error("nothing"), { code: "ENOTFOUND" });
      return found;
    };
    return {
      resolve4: (name: string) => answer("A", name),
      resolve6: (name: string) => answer("AAAA", name),
      resolveNs: (name: string) => answer("NS", name),
      resolveTxt: async (name: string) => [await answer("TXT", name)],
    } as unknown as Dns;
  };

const lookIn = (servers: World) =>
  look({ hosts: HOSTS, resolvers: [PUBLIC], whoAsks: WHO }, dnsOf(servers));

describe("names that lead here from the internet", () => {
  it("finds them, this network's address, and the domain they belong in", async () => {
    expect(await lookIn(world())).toEqual({
      address: HERE,
      doubts: [],
      leads: Object.fromEntries(HOSTS.map((name) => [name, [HERE]])),
      names: HOSTS.map((name) => ({ name, state: "ready" })),
      zone: "gracechurch.example",
    });
  });

  it("asks the domain's own server, which knows a new name at once", async () => {
    // The public one would remember that the names were not there.
    const servers = world();
    expect(Object.keys(servers[PUBLIC] ?? {})).not.toContain(`A ${HOSTS[0]}`);
    const { names } = await lookIn(world({ [OWN]: { [`A ${HOSTS[0]}`]: [HERE] } }));
    expect(names).toEqual([
      { name: HOSTS[0], state: "ready" },
      { name: HOSTS[1], state: "missing" },
    ]);
  });

  it("follows a name to another domain, and does without the own server when it doesn't answer", async () => {
    const elsewhere = { "A app.gracechurch.example": [HERE], [`A ${HOSTS[1]}`]: [HERE] };
    const base = world();
    for (const own of [{ [OWN]: {} }, {}] as World[]) {
      const servers: World = { ...base, [PUBLIC]: { ...base[PUBLIC], ...elsewhere } };
      delete servers[OWN];
      const { names } = await lookIn({ ...servers, ...own });
      expect(names.map(({ state }) => state)).toEqual(["ready", "ready"]);
    }
  });

  it("says where a name leads when that is not here", async () => {
    const { names } = await lookIn(
      world({
        [OWN]: {
          [`A ${HOSTS[0]}`]: ["198.51.100.9"],
          [`A ${HOSTS[1]}`]: [HERE],
          // A browser would try this one first, and the installation has none.
          [`AAAA ${HOSTS[1]}`]: ["2001:db8::1"],
        },
      }),
    );
    expect(names).toEqual([
      { at: "198.51.100.9", name: HOSTS[0], state: "elsewhere" },
      { at: "2001:db8::1", name: HOSTS[1], state: "elsewhere" },
    ]);
  });

  it("does not say that a name leads here when it can't know this network's address", async () => {
    // A provider that answers DNS itself, one service that is away, and both.
    for (const who of [
      { "192.0.2.61": {}, "192.0.2.62": { "TXT me.two.example": ["198.51.100.9"] } },
      { "192.0.2.62": { "TXT me.two.example": ["198.51.100.9"] } },
      { "192.0.2.61": {} },
      { "192.0.2.61": {}, "192.0.2.62": {} },
    ] as World[]) {
      const { address, names } = await lookIn(world(who));
      expect(address).toBeUndefined();
      expect(names).toEqual(HOSTS.map((name) => ({ name, state: "unknown" })));
    }
    // A private address is wrong whatever this network's is, and no address is none.
    const home = { [OWN]: { [`A ${HOSTS[0]}`]: ["192.168.1.20"] } };
    const { names } = await lookIn(world({ ...home, "192.0.2.61": {}, "192.0.2.62": {} }));
    expect(names).toEqual([
      { at: "192.168.1.20", name: HOSTS[0], state: "elsewhere" },
      { name: HOSTS[1], state: "missing" },
    ]);
  });

  it("does not take a question without an answer for none", async () => {
    const [first = "", second = ""] = HOSTS;
    const base = world()[PUBLIC];
    const own = { [`A ${first}`]: [HERE], [`A ${second}`]: [HERE], [`AAAA ${second}`]: null };
    const states = async (changes: World) =>
      (await lookIn(world(changes))).names.map(({ at, state }) => (at ? `${state} ${at}` : state));
    // The domain's own server doesn't say whether there is an IPv6 address. A public one does, or not.
    expect(await states({ [OWN]: own })).toEqual(["ready", "ready"]);
    const silent = { ...base, [`AAAA ${second}`]: null };
    expect(await states({ [OWN]: own, [PUBLIC]: silent })).toEqual(["ready", "unknown"]);
    const wrong = { ...base, [`AAAA ${second}`]: ["2001:db8::1"] };
    expect(await states({ [OWN]: own, [PUBLIC]: wrong })).toEqual([
      "ready",
      "elsewhere 2001:db8::1",
    ]);
    // Nothing at its own server: it may lead on to another domain, and only a public one would know.
    const leads = { ...base, [`A ${first}`]: null, [`A ${second}`]: [HERE] };
    expect(await states({ [OWN]: {}, [PUBLIC]: leads })).toEqual(["unknown", "ready"]);
    expect(await states({ [OWN]: { [`A ${first}`]: null }, [PUBLIC]: leads })).toEqual([
      "unknown",
      "ready",
    ]);
  });

  it("says every address that visitors can come to, and whether that is all there is to it", async () => {
    const [first, second] = HOSTS as [string, string];
    const six = "2606:4700::6810:84e5";
    const looked = async (changes: World) => {
      const { doubts, leads } = await lookIn(world(changes));
      return { doubts, first: leads[first] };
    };
    const has = (four: string[], sixes: string[]) => ({
      [OWN]: { [`A ${first}`]: four, [`AAAA ${first}`]: sixes, [`A ${second}`]: [HERE] },
    });
    expect(await looked(has([HERE], [six]))).toEqual({ doubts: [], first: [HERE, six] });
    // An address of a network's own is none, and somebody may be sent to it.
    for (const [four, sixes] of [
      [[HERE, "192.168.1.20"], [six]],
      [[HERE], [six, "fd00::20"]],
    ] as const) {
      expect(await looked(has([...four], [...sixes]))).toEqual({
        doubts: [first],
        first: [HERE, six],
      });
    }
    // Nobody says whether there are others of the other kind.
    const silent = { ...world()[PUBLIC], [`AAAA ${first}`]: null };
    const own = {
      [OWN]: { [`A ${first}`]: [HERE], [`AAAA ${first}`]: null, [`A ${second}`]: [HERE] },
    };
    expect(await looked({ ...own, [PUBLIC]: silent })).toEqual({ doubts: [first], first: [HERE] });
  });

  it("does not call a name missing when nobody answers", async () => {
    expect(await lookIn({})).toEqual({
      address: undefined,
      doubts: HOSTS,
      leads: Object.fromEntries(HOSTS.map((name) => [name, []])),
      names: HOSTS.map((name) => ({ name, state: "unknown" })),
      zone: undefined,
    });
  });
});

describe("this network's address", () => {
  it("is the one that both say, and one alone is not taken at its word", async () => {
    const ask = (one: string[] | undefined, two: string[] | undefined) =>
      publicAddress(
        WHO,
        dnsOf({
          ...(one ? { "192.0.2.61": { "A me.one.example": one } } : {}),
          ...(two ? { "192.0.2.62": { "TXT me.two.example": two } } : {}),
        }),
      );
    expect(await ask([HERE], [HERE])).toBe(HERE);
    // A provider that answers DNS itself: only one says anything, and it may be the provider's address.
    expect(await ask([HERE], undefined)).toBeUndefined();
    expect(await ask(undefined, ["198.51.100.9"])).toBeUndefined();
    expect(await ask([HERE, "198.51.100.9"], [HERE])).toBeUndefined();
    expect(await ask([HERE], ["198.51.100.9"])).toBeUndefined();
    expect(await ask(["100.70.1.2"], ["not an address"])).toBeUndefined();
    expect(await ask(undefined, undefined)).toBeUndefined();
  });

  it("is never one that many networks have", () => {
    for (const address of ["10.0.0.1", "100.64.0.1", "172.31.0.1", "192.168.0.1", "169.254.1.1"]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    for (const address of ["127.0.0.1", "0.0.0.0", "224.0.0.251", "300.1.1.1", "app", ""]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    for (const address of [HERE, "100.128.0.1", "172.32.0.1", "8.8.8.8"]) {
      expect(isPublicAddress(address), address).toBe(true);
    }
  });
});

describe("the program", () => {
  it("takes what deploy/public-check.conf says, and nothing else", async () => {
    const conf = await readFile(path.join(repositoryRoot, "deploy/public-check.conf"), "utf8");
    const values = Object.fromEntries(
      conf
        .split("\n")
        .filter((line) => line && !line.startsWith("#"))
        .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
    );
    expect(values).toEqual({
      directory: "https://acme-staging-v02.api.letsencrypt.org/directory",
      resolvers: "1.1.1.1,8.8.8.8",
      "who-asks": "A:myip.opendns.com@208.67.222.222,TXT:o-o.myaddr.l.google.com@216.239.32.10",
    });
    expect(readWhoAsks(values["who-asks"] ?? "")).toHaveLength(2);
    expect(readWhoAsks("MX:me.example@192.0.2.1")).toBeUndefined();
    const program = path.join(repositoryRoot, "deploy/scripts/public-names.mjs");
    const run = spawnSync(
      process.execPath,
      [program, values.resolvers ?? "", values["who-asks"] ?? "", "App.Example"],
      { encoding: "utf8", timeout: 20_000 },
    );
    expect(run).toMatchObject({ status: 2, stdout: "" });
  });
});
