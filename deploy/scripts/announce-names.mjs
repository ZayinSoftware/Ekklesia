// Answers for the installation's `.local` names on the church's own network (ADR 0135 §6): what phones
// and computers ask when they open `church.local`, by multicast DNS (RFC 6762). It is the whole program
// of the `announce` service, and of the installer's own questions, in an image that has Node:
//
//   serve <address> <marker> <name>...   answers for the names, while the file <marker> is there
//   ask <address> <name>...              prints `<name> <address>` for whoever answers for each
//   storage <address>                    prints the network storage that says it is there, as JSON
//
// Why not Avahi: its daemon answers on every network the host has, Docker's own among them, and by a
// shared configuration that is the church's; and it says nothing to a device that asks for an IPv6
// address too, which then waits. This answers on the one network <address> is on, and says that there is
// only the IPv4 address. Both can run beside each other: they share the port, as the RFC provides.
//
// What the network says is trusted for one thing only: that a name is taken. A name another device
// answers for is never answered for here; it is asked for again every RETRY_MS. That holds for a device
// with only an IPv6 address too. Phones and computers ask over IPv4 and IPv6, and would find both.
// Storage that is found is a suggestion: a person picks it, and what is kept there is encrypted.

import { createSocket } from "node:dgram";
import { existsSync } from "node:fs";
import { SocketAddress } from "node:net";
import { networkInterfaces } from "node:os";
import { fileURLToPath } from "node:url";

const GROUP = "224.0.0.251";
const GROUP6 = "ff02::fb";
const PORT = 5353;
const A = 1;
const PTR = 12;
const AAAA = 28;
const SRV = 33;
const NSEC = 47;
const ANY = 255;
const IN = 1;
/** In a question, "answer me alone"; in a record, "forget what you knew of this name". */
const TOP = 0x8000;
const RESPONSE = 0x8400;
const TTL_SECONDS = 120;
const LEGACY_TTL_SECONDS = 10;
const RETRY_MS = 60_000;
const PROBE_GAP_MS = 250;
const MARKER_MS = 2_000;
/** A record is not sent to everyone more often than this; to defend a name, more often. */
const REPEAT_MS = 1_000;
const DEFEND_MS = 250;

// --- Messages ---------------------------------------------------------------------------------------

const u16 = (value) => Buffer.from([(value >> 8) & 255, value & 255]);
/** A name's labels, one byte a character, so that a label may hold a dot or any alphabet. */
const labelBytes = (labels) =>
  Buffer.concat([
    ...labels.map((label) =>
      Buffer.concat([Buffer.from([label.length]), Buffer.from(label, "latin1")]),
    ),
    Buffer.from([0]),
  ]);
const nameBytes = (name) => labelBytes(name.split("."));
const addressBytes = (address) => Buffer.from(address.split(".").map(Number));
/** 16 bytes, as `networkInterfaces` writes an IPv6 address. */
const address6Text = (bytes) =>
  new SocketAddress({
    address: bytes.toString("hex").match(/.{4}/gu).join(":"),
    family: "ipv6",
  }).address;

const record = (name, type, kind, ttl, data) =>
  Buffer.concat([
    ...[nameBytes(name), u16(type), u16(kind), u16(ttl >>> 16), u16(ttl & 0xffff)],
    ...[u16(data.length), data],
  ]);
/** The name's address. */
const addressRecord = (name, address, ttl = TTL_SECONDS, kind = IN | TOP) =>
  record(name, A, kind, ttl, addressBytes(address));
/** That the address is all there is: no device waits for another kind (RFC 6762 §6.1). */
const onlyAddress = (name, ttl = TTL_SECONDS, kind = IN | TOP) =>
  record(name, NSEC, kind, ttl, Buffer.concat([nameBytes(name), Buffer.from([0, 1, 0x40])]));

const message = ({
  additional = [],
  answers = [],
  authority = [],
  flags = 0,
  id = 0,
  questions = [],
}) =>
  Buffer.concat([
    ...[id, flags, questions.length, answers.length, authority.length, additional.length].map(u16),
    ...questions.map(({ kind = IN, labels, name, type }) =>
      Buffer.concat([labels ? labelBytes(labels) : nameBytes(name), u16(type), u16(kind)]),
    ),
    ...answers,
    ...authority,
    ...additional,
  ]);

const nameOf = (labels) => labels.join(".").toLowerCase();

/**
 * A message's questions and records, or nothing when it is not one: whatever is on the network may
 * send anything. Names are in lower case.
 */
export function readMessage(bytes) {
  let at = 0;
  const number = (size) => {
    const value = bytes.readUIntBE(at, size);
    at += size;
    return value;
  };
  const readLabels = () => {
    const labels = [];
    let length = 0;
    let back;
    for (let hops = 0; ; ) {
      const size = number(1);
      if (size === 0) {
        break;
      }
      if (size >= 0xc0) {
        const target = ((size & 0x3f) << 8) | number(1);
        back ??= at;
        // Only ever backwards, so no two names can point at each other for ever.
        if (target >= at - 2 || ++hops > 16) {
          throw new RangeError();
        }
        at = target;
        continue;
      }
      length += size + 1;
      if (size > 63 || length > 255 || at + size > bytes.length) {
        throw new RangeError();
      }
      labels.push(bytes.toString("latin1", at, at + size));
      at += size;
    }
    at = back ?? at;
    return labels;
  };
  const name = () => nameOf(readLabels());
  try {
    const id = number(2);
    const flags = number(2);
    const counts = [number(2), number(2), number(2), number(2)];
    const questions = Array.from({ length: counts[0] }, () => {
      const asked = name();
      const type = number(2);
      const kind = number(2);
      return { alone: (kind & TOP) !== 0, kind: kind & ~TOP, name: asked, type };
    });
    const records = () => {
      const owner = name();
      const type = number(2);
      const kind = number(2) & ~TOP;
      const ttl = number(4);
      const size = number(2);
      const data = bytes.subarray(at, at + size);
      if (data.length !== size) {
        throw new RangeError();
      }
      const end = at + size;
      const address = type === A && kind === IN && size === 4 ? [...data].join(".") : undefined;
      const address6 = type === AAAA && kind === IN && size === 16 ? address6Text(data) : undefined;
      let target;
      if (kind === IN && (type === PTR || type === SRV)) {
        // A service's priority, weight and port come before its host.
        at += type === SRV ? 6 : 0;
        target = readLabels();
      }
      at = end;
      return { address, address6, name: owner, target, ttl, type };
    };
    const [answers, authority, additional] = counts
      .slice(1)
      .map((count) => Array.from({ length: count }, records));
    return {
      additional,
      answers,
      authority,
      flags,
      id,
      questions,
      response: (flags & 0x8000) !== 0,
    };
  } catch {
    return undefined;
  }
}

// --- One name ---------------------------------------------------------------------------------------

/**
 * One name's answers: first it asks whether anyone else answers for it, then it answers, and it stops
 * at once when somebody does after all (RFC 6762 §8, §9). `send` takes a message for everyone, or for
 * one asker. `own6` says whether an IPv6 address is this host's own on that network, which its Avahi may
 * give for the name. Time comes from outside, so that a test can make it.
 */
export class AnnouncedName {
  #address;
  #name;
  #own6;
  #random;
  #say;
  #send;
  #now;
  #wait;
  /** `off`, `asking`, `ours`, or `taken`. */
  #state = "off";
  #timer;
  #sentAt = Number.NEGATIVE_INFINITY;

  constructor({
    address,
    name,
    now = Date.now,
    own6 = () => false,
    random = Math.random,
    say,
    send,
    wait,
  }) {
    this.#address = address;
    this.#name = name;
    this.#now = now;
    this.#own6 = own6;
    this.#random = random;
    this.#say = say;
    this.#send = send;
    this.#wait =
      wait ??
      ((ms, then) => {
        const timer = setTimeout(then, ms);
        return () => clearTimeout(timer);
      });
  }

  get state() {
    return this.#state;
  }

  start() {
    if (this.#state === "off") {
      this.#ask();
    }
  }

  /** Takes the name back from every device that remembers it. */
  stop() {
    this.#timer?.();
    if (this.#state === "ours") {
      this.#send(
        message({ answers: [addressRecord(this.#name, this.#address, 0)], flags: RESPONSE }),
      );
      this.#say(`${this.#name} is no longer answered for.`);
    }
    this.#state = "off";
  }

  #after(ms, then) {
    this.#timer?.();
    this.#timer = this.#wait(ms, then);
  }

  #ask(delay = Math.floor(this.#random() * PROBE_GAP_MS)) {
    this.#state = "asking";
    const probe = (times) => {
      if (times === 0) {
        this.#own();
        return;
      }
      this.#send(
        message({
          authority: [addressRecord(this.#name, this.#address, TTL_SECONDS, IN)],
          questions: [{ kind: IN | TOP, name: this.#name, type: ANY }],
        }),
      );
      this.#after(PROBE_GAP_MS, () => probe(times - 1));
    };
    this.#after(delay, () => probe(3));
  }

  #own() {
    this.#state = "ours";
    this.#say(`${this.#name} leads here, to ${this.#address}.`);
    this.#announce();
    this.#after(REPEAT_MS, () => this.#announce());
  }

  #announce() {
    this.#sentAt = this.#now();
    this.#send(
      message({
        additional: [onlyAddress(this.#name)],
        answers: [addressRecord(this.#name, this.#address)],
        flags: RESPONSE,
      }),
    );
  }

  #lose(address) {
    this.#state = "taken";
    this.#say(
      `${this.#name} is not answered for: ${address} on this network already answers for it.`,
    );
    this.#after(RETRY_MS, () => this.#ask());
  }

  /** Whether a record is another device's claim to this name. */
  #claims({ address, address6, name, ttl }) {
    return (
      name === this.#name &&
      ttl > 0 &&
      ((address !== undefined && address !== this.#address) ||
        (address6 !== undefined && !this.#own6(address6)))
    );
  }

  hear(heard, asker) {
    if (this.#state === "off" || this.#state === "taken") {
      return;
    }
    if (heard.response) {
      const claim = [...heard.answers, ...heard.additional].find((one) => this.#claims(one));
      if (claim && this.#state === "asking") {
        this.#lose(claim.address ?? claim.address6);
      } else if (claim) {
        // Both answer: whoever is still there when asked keeps it.
        this.#ask(0);
      }
      return;
    }
    if (this.#state === "asking") {
      const others = heard.authority.filter((one) => this.#claims(one));
      const other = others.find(({ address }) => address !== undefined);
      // Two devices that ask at once: the greater address goes on, the other waits and asks again. One
      // with only an IPv6 address is the greater (RFC 6762 §8.2: the kind of record counts first).
      if (
        other
          ? addressBytes(other.address).compare(addressBytes(this.#address)) > 0
          : others.length > 0
      ) {
        this.#ask(1_000);
      }
      return;
    }
    this.#answer(heard, asker);
  }

  #answer(heard, asker) {
    const asked = heard.questions.filter(
      ({ kind, name }) => name === this.#name && (kind === IN || kind === ANY),
    );
    if (asked.length === 0) {
      return;
    }
    const wanted = asked.some(({ type }) => type === A || type === ANY);
    if (
      wanted &&
      heard.answers.some(
        ({ address, name, ttl }) =>
          name === this.#name && address === this.#address && ttl >= TTL_SECONDS / 2,
      )
    ) {
      return;
    }
    if (asker.port !== PORT) {
      // Not a multicast DNS program, but one that can ask: an answer as from any DNS server.
      const [first] = asked;
      const own = wanted
        ? addressRecord(this.#name, this.#address, LEGACY_TTL_SECONDS, IN)
        : onlyAddress(this.#name, LEGACY_TTL_SECONDS, IN);
      this.#send(
        message({ answers: [own], flags: RESPONSE, id: heard.id, questions: [{ ...first }] }),
        asker,
      );
      return;
    }
    const answer = message({
      additional: wanted ? [onlyAddress(this.#name)] : [],
      answers: [wanted ? addressRecord(this.#name, this.#address) : onlyAddress(this.#name)],
      flags: RESPONSE,
    });
    if (asked.every(({ alone }) => alone)) {
      this.#send(answer, asker);
      if (this.#now() - this.#sentAt < (TTL_SECONDS * 1000) / 4) {
        return;
      }
    }
    const least = heard.authority.length > 0 ? DEFEND_MS : REPEAT_MS;
    if (this.#now() - this.#sentAt >= least) {
      this.#sentAt = this.#now();
      this.#send(answer);
    }
  }
}

// --- The network ------------------------------------------------------------------------------------

/** Whether an address is on the network that this host's own <address> is on. */
export function onNetwork(address, netmask, other) {
  const [own, mask, given] = [address, netmask, other].map((text) =>
    addressBytes(text).readUInt32BE(),
  );
  return ((own ^ given) & mask) === 0;
}

function netmaskOf(address) {
  return Object.values(networkInterfaces())
    .flat()
    .find((entry) => entry.family === "IPv4" && entry.address === address)?.netmask;
}

/**
 * The interface that this host's own <address> is on, and the IPv6 addresses it has there. One of another
 * interface says nothing here: a link-local address is only its link's, and another device can have the
 * same one on this link.
 */
export function interfaceOf(address, interfaces = networkInterfaces()) {
  // A second IPv4 address may be listed as `eth0:1`.
  const all = Object.entries(interfaces).map(([label, found]) => [label.split(":")[0], found]);
  const name = all.find(([, found]) => found.some((entry) => entry.address === address))?.[0];
  const here = all.flatMap(([other, found]) => (other === name ? found : []));
  return {
    addresses6: here.filter(({ family }) => family === "IPv6").map((entry) => entry.address),
    name,
  };
}

/** Whether an IPv6 address heard on the network of <address> is this host's own. */
const isOwn6 = (address, address6) => interfaceOf(address).addresses6.includes(address6);

/** A socket that hears what is sent to a group, and sends to it, on one interface alone. */
async function joinGroup(type, group, from, bound = group) {
  const socket = createSocket({ ipv6Only: type === "udp6", reuseAddr: true, type });
  await new Promise((resolve, reject) => {
    socket.once("error", reject);
    // The group's own address: what is sent to this host alone stays with whoever else has the port.
    socket.bind(PORT, bound, resolve);
  });
  socket.addMembership(group, from);
  socket.setMulticastInterface(from);
  socket.setMulticastTTL(255);
  // This host asks for the names too, and another program of it may answer for one.
  socket.setMulticastLoopback(true);
  return socket;
}

/** The network <address> is on, by IPv4 and, where the host has it there, IPv6; nothing else of it. */
async function openNetwork(address, hear) {
  const netmask = netmaskOf(address);
  if (netmask === undefined) {
    throw new Error(`${address} is no address of this host.`);
  }
  const listen = (socket, near) =>
    socket.on("message", (bytes, asker) => {
      const heard = near(asker) ? readMessage(bytes) : undefined;
      if (heard && (!heard.response || asker.port === PORT)) {
        hear(heard, asker);
      }
    });
  const four = await joinGroup("udp4", GROUP, address);
  listen(four, (asker) => onNetwork(address, netmask, asker.address));
  const { addresses6, name } = interfaceOf(address);
  const group6 = `${GROUP6}%${name}`;
  // Bound to the interface, and no router passes this group on: whoever is heard is on the network.
  const six = addresses6.length > 0 && (await joinGroup("udp6", GROUP6, `::%${name}`, group6));
  if (six) {
    listen(six, () => true);
  }
  // A network that is gone for a moment is asked and told again: nothing is lost with one message.
  const lost = () => undefined;
  const send = (bytes, asker) => {
    if (asker) {
      (asker.address.includes(":") ? six : four).send(bytes, asker.port, asker.address, lost);
      return;
    }
    four.send(bytes, PORT, GROUP, lost);
    if (six) {
      six.send(bytes, PORT, group6, lost);
    }
  };
  const close = (socket) => socket && new Promise((resolve) => socket.close(resolve));
  return { close: () => Promise.all([close(four), close(six)]), send };
}

/** Who answers for each name: `Map` of the name to every address given for it, but this host's IPv6. */
export async function askNetwork(address, names, ms = 1_500) {
  const found = new Map(names.map((name) => [name, new Set()]));
  const network = await openNetwork(address, (heard) => {
    for (const { address: four, address6, name, ttl } of heard.response ? heard.answers : []) {
      const other6 = address6 !== undefined && !isOwn6(address, address6);
      const given = four ?? (other6 ? address6 : undefined);
      if (given !== undefined && ttl > 0) {
        found.get(name)?.add(given);
      }
    }
  });
  const question = message({
    questions: names.flatMap((name) => [A, AAAA].map((type) => ({ name, type }))),
  });
  network.send(question);
  await new Promise((resolve) => setTimeout(resolve, ms / 2));
  network.send(question);
  await new Promise((resolve) => setTimeout(resolve, ms / 2));
  await network.close();
  return found;
}

/** What file servers announce themselves as (RFC 6763). */
const SMB = "_smb._tcp.local";

/**
 * The file servers that a network's messages tell of, but for this host's own. One is announced in
 * three records, its name's, its host's and its address's, and not every device sends them together.
 */
export class StorageFound {
  #address;
  #netmask;
  /** By name: how it is written, and what it runs on. */
  #servers = new Map();
  /** By host: its addresses on this network. Another device may have the same name, or one device two. */
  #addresses = new Map();

  constructor(address, netmask) {
    this.#address = address;
    this.#netmask = netmask;
  }

  /** Takes a message, and gives what to ask to know the rest. */
  hear({ additional, answers }) {
    const records = [...answers, ...additional].filter(({ ttl }) => ttl > 0);
    for (const { name, target, type } of records) {
      if (type === PTR && name === SMB && target?.length === 4 && nameOf(target).endsWith(SMB)) {
        const known = this.#servers.get(nameOf(target));
        this.#servers.set(nameOf(target), { host: known?.host, labels: target });
      }
    }
    for (const { address, name, target, type } of records) {
      const server = this.#servers.get(name);
      if (server && type === SRV && target) {
        server.host = target;
      }
      if (address !== undefined && onNetwork(this.#address, this.#netmask, address)) {
        this.#addresses.set(name, (this.#addresses.get(name) ?? new Set()).add(address));
      }
    }
    return [...this.#servers.values()].flatMap(({ host, labels }) =>
      host === undefined
        ? [{ labels, type: SRV }]
        : this.#addresses.has(nameOf(host))
          ? []
          : [{ labels: host, type: A }],
    );
  }

  /** By name, each address once. */
  get servers() {
    const found = new Map();
    for (const { host, labels } of this.#servers.values()) {
      for (const address of (host && this.#addresses.get(nameOf(host))) ?? []) {
        if (address !== this.#address) {
          found.set(address, {
            address,
            name: Buffer.from(labels[0], "latin1").toString(),
          });
        }
      }
    }
    return [...found.values()].sort((one, other) => one.name.localeCompare(other.name));
  }
}

/** The network storage that answers within the time. */
export async function findStorage(address, ms = 3_000) {
  const found = new StorageFound(address, netmaskOf(address));
  const asked = new Set();
  const network = await openNetwork(address, (heard) => {
    if (!heard.response) {
      return;
    }
    const missing = found.hear(heard).filter(({ labels }) => !asked.has(nameOf(labels)));
    if (missing.length > 0) {
      for (const { labels } of missing) {
        asked.add(nameOf(labels));
      }
      network.send(message({ questions: missing }));
    }
  });
  const question = message({ questions: [{ name: SMB, type: PTR }] });
  for (let turn = 0; turn < 3; turn += 1) {
    asked.clear();
    network.send(question);
    await new Promise((resolve) => setTimeout(resolve, ms / 3));
  }
  await network.close();
  return found.servers;
}

async function serve(address, marker, names) {
  const say = (line) => console.log(line);
  let owned = [];
  const network = await openNetwork(address, (heard, asker) => {
    for (const name of owned) {
      name.hear(heard, asker);
    }
  });
  owned = names.map(
    (name) =>
      new AnnouncedName({
        address,
        name,
        own6: (address6) => isOwn6(address, address6),
        say,
        send: network.send,
      }),
  );
  const look = () => {
    if (netmaskOf(address) === undefined) {
      // Docker starts this again, until the network is back.
      console.error(`${address} is no longer an address of this host.`);
      process.exit(1);
    }
    const open = existsSync(marker);
    for (const name of owned) {
      open ? name.start() : name.stop();
    }
  };
  look();
  const looking = setInterval(look, MARKER_MS);
  const end = async () => {
    clearInterval(looking);
    for (const name of owned) {
      name.stop();
    }
    await network.close();
    process.exit(0);
  };
  process.once("SIGTERM", end);
  process.once("SIGINT", end);
}

const NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.local$/u;

async function main([command, address, ...rest]) {
  if (command === "storage" && rest.length === 0) {
    console.log(JSON.stringify(await findStorage(address)));
    return;
  }
  const names = command === "serve" ? rest.slice(1) : rest;
  if (names.length === 0 || !names.every((name) => NAME.test(name))) {
    throw new Error("The names to answer for have to be <name>.local.");
  }
  if (command === "serve") {
    await serve(address, rest[0], names);
  } else if (command === "ask") {
    for (const [name, addresses] of await askNetwork(address, names)) {
      for (const found of addresses) {
        console.log(`${name} ${found}`);
      }
    }
  } else {
    throw new Error("announce-names.mjs serve|ask|storage <address> ...");
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : "The network could not be reached.");
    process.exit(1);
  });
}
