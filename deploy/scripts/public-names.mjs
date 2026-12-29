// Whether an installation's names lead here from the internet (ADR 0135 §6), asked while the person is
// still adding them. The setup runs it in a short-lived container, only once the person has chosen to
// be reached through the church's own router. It asks DNS and nothing else.
//
//   node public-names.mjs <resolvers> <who asks> <host name>...
//       <resolvers>  public DNS servers, `<address>,<address>`
//       <who asks>   names whose answer is the address the question came from, each at the server that
//                    says so: `A:<name>@<server>` or `TXT:<name>@<server>`, joined by commas
//
// One line for each thing it found:
//   public <IPv4 address>                 this network's address on the internet
//   zone <name>                           the domain the first host name's record belongs in
//   name <host name> ready                it leads here, by all that was asked
//   name <host name> missing              it leads nowhere
//   name <host name> elsewhere <address>  it leads to another server
//   name <host name> unknown              not everything that would show it was answered
//   leads <host name> <address>,...       every address that it has on the internet
//   doubt <host name>                     those may not be all: nobody answered for one kind of address, or
//                                         it also has one that is no address on the internet
//
// Each name is looked up at its own domain's servers first. A public one remembers for up to hours that
// a name was not there, which is what it was before the person added it.

import { Resolver } from "node:dns/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HOST_NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/u;
// Answers that say there is no such record, as opposed to no answer.
const NOTHING = new Set(["ENOTFOUND", "ENODATA"]);

/** dnsAt <servers>: a resolver that asks these servers, and gives up on each after a moment. */
export function dnsAt(servers) {
  const resolver = new Resolver({ timeout: 2_000, tries: 2 });
  resolver.setServers(servers);
  return resolver;
}

/** isPublicAddress <address>: an IPv4 address that belongs to one network on the internet. */
export function isPublicAddress(address) {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part > 255))
    return false;
  const [a, b] = parts;
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

/** isPublicSix <address>: an IPv6 address of the internet's own range. */
export const isPublicSix = (address) => /^[23][0-9a-f]{3}:/iu.test(address);

/** records <ask>: what was found, none, or `undefined` when nobody answered. */
async function records(ask) {
  try {
    return await ask();
  } catch (error) {
    return NOTHING.has(error?.code) ? [] : undefined;
  }
}

/**
 * publicAddress <who asks> [resolver]: this network's address on the internet, when everyone who is asked
 * says the same, and `undefined` otherwise. Some providers answer DNS questions themselves: then one may
 * say nothing, and the other the address of the provider's own DNS server.
 */
export async function publicAddress(whoAsks, at = dnsAt) {
  const said = await Promise.all(
    whoAsks.map(async ({ name, server, type }) => {
      const dns = at([server]);
      const found = await records(() =>
        type === "TXT" ? dns.resolveTxt(name) : dns.resolve4(name),
      );
      return found?.flat().filter(isPublicAddress) ?? [];
    }),
  );
  const [address] = said[0] ?? [];
  return said.every((addresses) => addresses.length === 1 && addresses[0] === address)
    ? address
    : undefined;
}

/** zoneOf <host name> <resolver>: the domain its record belongs in, and that domain's own servers. */
export async function zoneOf(host, dns) {
  const labels = host.split(".");
  // The last label alone is nobody's domain.
  for (let from = 0; from < labels.length - 1; from += 1) {
    const zone = labels.slice(from).join(".");
    const servers = await records(() => dns.resolveNs(zone));
    if (servers === undefined) return undefined;
    if (servers.length === 0) continue;
    const addresses = await Promise.all(
      servers.slice(0, 3).map((server) => records(() => dns.resolve4(server))),
    );
    return { servers: addresses.flatMap((found) => found ?? []), zone };
  }
  return undefined;
}

/** leadsTo <host name> <its zone> <resolver>: its addresses, each kind `undefined` when nobody answers. */
async function leadsTo(host, zone, dns, at) {
  const ask = async (server) => {
    const [four, six] = await Promise.all([
      records(() => server.resolve4(host)),
      records(() => server.resolve6(host)),
    ]);
    return { four, six };
  };
  const own = zone?.servers.length ? await ask(at(zone.servers)) : {};
  if (own.four && own.six && own.four.length + own.six.length > 0) return own;
  // A domain's own server only names another domain that the name leads on to. So its "nothing" is not the
  // end of it either.
  const open = await ask(dns);
  return {
    four: own.four?.length ? own.four : open.four,
    six: own.six?.length ? own.six : open.six,
  };
}

/** look: every host name's state, with the address and the zone they are about. */
export async function look({ hosts, resolvers, whoAsks }, at = dnsAt) {
  const dns = at(resolvers);
  const [address, zone] = await Promise.all([publicAddress(whoAsks, at), zoneOf(hosts[0], dns)]);
  const leads = {};
  const doubts = new Set();
  const names = await Promise.all(
    hosts.map(async (name) => {
      const { four, six } = await leadsTo(name, zone, dns, at);
      leads[name] = [...(four ?? []).filter(isPublicAddress), ...(six ?? []).filter(isPublicSix)];
      if (!four || !six || leads[name].length < four.length + six.length) doubts.add(name);
      // The installation answers on IPv4 alone, and a browser would try the other first.
      const wrong =
        six?.[0] ?? four?.find((own) => (address ? own !== address : !isPublicAddress(own)));
      if (wrong !== undefined) return { at: wrong, name, state: "elsewhere" };
      if (four?.length === 0) return { name, state: "missing" };
      // An address that can't be compared, or a question without an answer, shows nothing either way.
      return { name, state: four && six && address ? "ready" : "unknown" };
    }),
  );
  return {
    address,
    doubts: hosts.filter((name) => doubts.has(name)),
    leads,
    names,
    zone: zone?.zone,
  };
}

/** readWhoAsks <text>: the third form of the usage above, or nothing when it is not that. */
export function readWhoAsks(text) {
  const read = text.split(",").map((one) => {
    const [, type, name, server] = /^(A|TXT):([a-z0-9.-]+)@([0-9.]+(?::[0-9]+)?)$/u.exec(one) ?? [];
    return server === undefined ? undefined : { name, server, type };
  });
  return read.includes(undefined) ? undefined : read;
}

async function main([resolvers = "", whoAsks = "", ...hosts]) {
  const asking = readWhoAsks(whoAsks);
  if (!asking || hosts.length === 0 || !hosts.every((host) => HOST_NAME.test(host))) {
    console.error("public-names.mjs <resolvers> <who asks> <host name>...");
    return 2;
  }
  const found = await look({ hosts, resolvers: resolvers.split(","), whoAsks: asking });
  if (found.address) console.log(`public ${found.address}`);
  if (found.zone) console.log(`zone ${found.zone}`);
  for (const { at, name, state } of found.names) {
    console.log(["name", name, state, at].filter(Boolean).join(" "));
  }
  for (const [name, addresses] of Object.entries(found.leads)) {
    const all = addresses.map((one) => (one.includes(":") ? `[${one}]` : one));
    if (all.length > 0) console.log(`leads ${name} ${all.join(",")}`);
  }
  for (const name of found.doubts) console.log(`doubt ${name}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
