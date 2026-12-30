import { EventEmitter } from "node:events";
import type { networkInterfaces } from "node:os";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  AnnouncedName,
  type Asker,
  askNetwork,
  type HeardMessage,
  interfaceOf,
  onNetwork,
  readMessage,
  StorageFound,
} from "../deploy/scripts/announce-names.mjs";

/**
 * The installation's names on the church's own network (ADR 0135 §6): what announce-names.mjs says to
 * whom, by multicast DNS (RFC 6762), with the network and the clock in the test's hands. Between two
 * machines, and beside Avahi, it is proved by scripts/test-installer.sh.
 */

const OURS = "192.168.1.20";
const OTHER = "192.168.1.44";
/** Another device's, and this host's own, which its Avahi gives for the host's name. */
const OTHER6 = "fd00:1:2::44";
const OWN6 = "fe80::1";
const PHONE: Asker = { address: "192.168.1.77", port: 5353 };
/** A device that has no IPv4 address at all. */
const DEVICE6: Asker = { address: "fe80::44%eth0", port: 5353 };
const PROGRAM: Asker = { address: "192.168.1.78", port: 40_001 };
const [A, NSEC, AAAA, ANY] = [1, 47, 28, 255];

/** This host's interfaces, and what the devices on the network of the asked one say to each question. */
const host = vi.hoisted(() => ({
  interfaces: {} as ReturnType<typeof networkInterfaces>,
  says: [] as { bytes: Buffer; from: { address: string; port: number } }[],
}));
vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  networkInterfaces: () => host.interfaces,
}));
vi.mock("node:dgram", () => ({
  createSocket: ({ type }: { type: string }) => {
    const socket = new EventEmitter();
    const nothing = () => undefined;
    return Object.assign(socket, {
      addMembership: nothing,
      bind: (_port: number, _address: string, then: () => void) => then(),
      close: (then: () => void) => then(),
      send: () => {
        for (const { bytes, from } of host.says) {
          if (from.address.includes(":") === (type === "udp6")) {
            socket.emit("message", bytes, from);
          }
        }
      },
      setMulticastInterface: nothing,
      setMulticastLoopback: nothing,
      setMulticastTTL: nothing,
    });
  },
}));

const hex = (...parts: string[]) => Buffer.from(parts.join("").replaceAll(" ", ""), "hex");
/** `church.local`, as a message writes it. */
const NAME = "06 636875726368 05 6c6f63616c 00";
const ask = (type: string, kind = "0001", authority = "") =>
  hex("0000 0000 0001 0000", authority ? "0001" : "0000", "0000", NAME, type, kind, authority);
const record = (address: string, ttl = "00000078") =>
  `${NAME} 0001 8001 ${ttl} 0004 ${Buffer.from(address.split(".").map(Number)).toString("hex")}`;
const reply = (address: string, ttl?: string) =>
  hex("0000 8400 0000 0001 0000 0000", record(address, ttl));
const DATA6: Record<string, string> = {
  [OTHER6]: "fd000001000200000000000000000044",
  [OWN6]: "fe800000000000000000000000000001",
};
const record6 = (address: string, ttl = "00000078") =>
  `${NAME} 001c 8001 ${ttl} 0010 ${DATA6[address]}`;
const reply6 = (address: string, ttl?: string) =>
  hex("0000 8400 0000 0001 0000 0000", record6(address, ttl));

describe("a message", () => {
  it("is read as other programs write it, also with a name that points back at another", () => {
    expect(readMessage(ask("0001"))).toEqual({
      additional: [],
      answers: [],
      authority: [],
      flags: 0,
      id: 0,
      questions: [{ alone: false, kind: 1, name: "church.local", type: A }],
      response: false,
    });
    // Two answers, the second one's name `c00c`: the first one's, at byte 12.
    const two = readMessage(
      hex(
        ...["0000 8400 0000 0002 0000 0000", record(OURS)],
        ...["c00c 001c 8001 00000078 0010", "fe80".padEnd(32, "0")],
      ),
    );
    expect(
      two?.answers.map(({ address, address6, name, type }) => [name, type, address, address6]),
    ).toEqual([
      ["church.local", A, OURS, undefined],
      ["church.local", AAAA, undefined, "fe80::"],
    ]);
  });

  it("is ignored when it is none: cut short anywhere, or a name that points at itself", () => {
    const whole = reply(OURS);
    for (let length = 0; length < whole.length; length += 1) {
      expect(readMessage(whole.subarray(0, length)), `${length} bytes`).toBeUndefined();
    }
    expect(readMessage(hex("0000 0000 0001 0000 0000 0000 c00c 0001 0001"))).toBeUndefined();
    expect(readMessage(hex("0000 0000 ffff ffff ffff ffff", NAME))).toBeUndefined();
  });
});

describe("a name", () => {
  let clock: number;
  let later: { at: number; then: () => void }[];
  let sent: { message: HeardMessage; to: Asker | undefined }[];
  let said: string[];
  let name: AnnouncedName;

  beforeEach(() => {
    clock = 0;
    later = [];
    sent = [];
    said = [];
    name = new AnnouncedName({
      address: OURS,
      name: "church.local",
      now: () => clock,
      own6: (address) => address === OWN6,
      random: () => 0.5,
      say: (line) => said.push(line),
      send: (bytes, to) => {
        const message = readMessage(bytes);
        expect(message).toBeDefined();
        sent.push({ message: message as HeardMessage, to });
      },
      wait: (ms, then) => {
        const one = { at: clock + ms, then };
        later.push(one);
        return () => {
          later = later.filter((other) => other !== one);
        };
      },
    });
  });
  const pass = (ms: number) => {
    const end = clock + ms;
    for (;;) {
      const next = later.filter(({ at }) => at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) {
        break;
      }
      later = later.filter((other) => other !== next);
      clock = next.at;
      next.then();
    }
    clock = end;
  };
  const hear = (bytes: Buffer, asker = PHONE) =>
    name.hear(readMessage(bytes) as HeardMessage, asker);
  const given = ({ answers }: HeardMessage) =>
    answers.map(({ address, ttl, type }) => [type, address, ttl]);
  /** Asked whether it is free, and nobody answered. */
  const owned = () => {
    name.start();
    pass(3_000);
    expect(name.state).toBe("ours");
    sent = [];
  };

  it("is asked for three times before it is answered for, and then said twice", () => {
    name.start();
    expect(sent).toEqual([]);
    pass(800);
    expect(name.state).toBe("asking");
    expect(sent).toHaveLength(3);
    for (const { message, to } of sent) {
      expect(to).toBeUndefined();
      expect(message.response).toBe(false);
      expect(message.questions).toEqual([
        { alone: true, kind: 1, name: "church.local", type: ANY },
      ]);
      expect(message.authority.map(({ address }) => address)).toEqual([OURS]);
    }
    // Nobody is answered yet.
    hear(ask("0001"));
    expect(sent).toHaveLength(3);
    pass(2_000);
    expect(name.state).toBe("ours");
    const announced = sent.slice(3);
    expect(announced.map(({ message }) => given(message))).toEqual([
      [[A, OURS, 120]],
      [[A, OURS, 120]],
    ]);
    expect(announced[0]?.message.additional.map(({ type }) => type)).toEqual([NSEC]);
    expect(said).toEqual([`church.local leads here, to ${OURS}.`]);
  });

  it("is given to whoever asks: everyone, one device alone, or a plain DNS program", () => {
    owned();
    hear(ask("0001"));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBeUndefined();
    expect(given(sent[0]?.message as HeardMessage)).toEqual([[A, OURS, 120]]);
    sent = [];
    hear(ask("00ff", "8001"));
    expect(sent.map(({ to }) => to)).toEqual([PHONE]);
    sent = [];
    const plain = ask("0001");
    plain.writeUInt16BE(0x1234, 0);
    hear(plain, PROGRAM);
    expect(sent.map(({ to }) => to)).toEqual([PROGRAM]);
    expect(sent[0]?.message).toMatchObject({ id: 0x1234, questions: [{ name: "church.local" }] });
    expect(given(sent[0]?.message as HeardMessage)).toEqual([[A, OURS, 10]]);
  });

  it("has no other kind of address, and says so instead of leaving a device to wait", () => {
    owned();
    hear(ask("001c"));
    expect(sent).toHaveLength(1);
    expect(given(sent[0]?.message as HeardMessage)).toEqual([[NSEC, undefined, 120]]);
  });

  it("is not repeated to those who just heard it, nor to one who knows it", () => {
    owned();
    hear(ask("0001"));
    hear(ask("0001"));
    pass(500);
    hear(ask("0001"));
    expect(sent).toHaveLength(1);
    pass(600);
    hear(ask("0001"));
    expect(sent).toHaveLength(2);
    pass(2_000);
    const known = Buffer.concat([ask("0001"), hex(record(OURS))]);
    known.writeUInt16BE(1, 6);
    hear(known);
    expect(sent).toHaveLength(2);
  });

  it("answers for no other name", () => {
    owned();
    const other = ask("0001");
    other.write("chapel", 13, "latin1");
    hear(other);
    expect(sent).toEqual([]);
  });

  it("is left to another device that answers for it, and asked for again after a minute", () => {
    name.start();
    pass(400);
    hear(reply(OTHER), { address: OTHER, port: 5353 });
    expect(name.state).toBe("taken");
    expect(said).toEqual([
      `church.local is not answered for: ${OTHER} on this network already answers for it.`,
    ]);
    sent = [];
    hear(ask("0001"));
    pass(59_000);
    expect(sent).toEqual([]);
    pass(4_000);
    expect(name.state).toBe("ours");
  });

  it("is asked for again when another device answers for it later, and kept if that one is gone", () => {
    owned();
    hear(reply(OTHER));
    expect(name.state).toBe("asking");
    pass(2_000);
    expect(name.state).toBe("ours");
    hear(reply(OTHER));
    pass(300);
    hear(reply(OTHER));
    expect(name.state).toBe("taken");
  });

  it("is not lost to a device that gives it up, nor to its own answers heard again", () => {
    owned();
    hear(reply(OTHER, "00000000"));
    hear(reply(OURS));
    expect(name.state).toBe("ours");
  });

  it("goes to the greater address when two ask for it at once", () => {
    const claim = (address: string) => ask("00ff", "8001", record(address));
    name.start();
    pass(200);
    hear(claim("192.168.1.3"));
    pass(700);
    expect(name.state).toBe("ours");
    name.stop();
    name.start();
    pass(200);
    sent = [];
    hear(claim("192.168.1.200"));
    pass(900);
    expect(name.state).toBe("asking");
    expect(sent).toEqual([]);
    hear(reply("192.168.1.200"));
    expect(name.state).toBe("taken");
  });

  it("is left to a device that has only an IPv6 address, also when that one appears later", () => {
    name.start();
    pass(400);
    hear(reply6(OTHER6), DEVICE6);
    expect(name.state).toBe("taken");
    expect(said).toEqual([
      `church.local is not answered for: ${OTHER6} on this network already answers for it.`,
    ]);
    sent = [];
    hear(ask("0001"));
    expect(sent).toEqual([]);
    // It is gone after a minute, and comes back once the name is ours.
    pass(63_000);
    expect(name.state).toBe("ours");
    hear(reply6(OTHER6), DEVICE6);
    expect(name.state).toBe("asking");
    pass(300);
    hear(reply6(OTHER6), DEVICE6);
    expect(name.state).toBe("taken");
  });

  it("is not lost to this host's own IPv6 address, nor to one that is given up", () => {
    name.start();
    pass(400);
    hear(reply6(OWN6));
    hear(reply6(OTHER6, "00000000"), DEVICE6);
    pass(3_000);
    expect(name.state).toBe("ours");
    hear(reply6(OWN6));
    hear(reply6(OTHER6, "00000000"), DEVICE6);
    expect(name.state).toBe("ours");
  });

  it("goes to a device with only an IPv6 address when both ask for it at once", () => {
    name.start();
    pass(200);
    sent = [];
    hear(ask("00ff", "8001", record6(OTHER6)), DEVICE6);
    pass(900);
    expect(name.state).toBe("asking");
    expect(sent).toEqual([]);
    hear(reply6(OTHER6), DEVICE6);
    expect(name.state).toBe("taken");
  });

  it("is defended against one that asks whether it is free", () => {
    owned();
    hear(ask("00ff", "8001", record(OTHER)));
    expect(sent.some(({ message }) => given(message)[0]?.[1] === OURS)).toBe(true);
    expect(name.state).toBe("ours");
  });

  it("is taken back when the installation is closed, and nobody is answered then", () => {
    owned();
    name.stop();
    expect(sent.map(({ message }) => given(message))).toEqual([[[A, OURS, 0]]]);
    sent = [];
    hear(ask("0001"));
    pass(120_000);
    expect(sent).toEqual([]);
    name.start();
    pass(3_000);
    expect(name.state).toBe("ours");
  });
});

describe("network storage", () => {
  const label = (text: string) => {
    const bytes = Buffer.from(text);
    return Buffer.concat([Buffer.from([bytes.length]), bytes]).toString("hex");
  };
  const name = (...labels: string[]) => `${labels.map(label).join("")}00`;
  const SMB = name("_smb", "_tcp", "local");
  const row = (owner: string, type: string, data: string, ttl = "00000078") =>
    `${owner}${type}0001${ttl}${(data.length / 2).toString(16).padStart(4, "0")}${data}`;
  const pointer = (shown: string, ttl?: string) =>
    row(SMB, "000c", name(shown, "_smb", "_tcp", "local"), ttl);
  const service = (shown: string, host: string) =>
    row(name(shown, "_smb", "_tcp", "local"), "0021", `0000000001bd${name(host, "local")}`);
  const address = (host: string, at: string) =>
    row(name(host, "local"), "0001", Buffer.from(at.split(".").map(Number)).toString("hex"));
  /** What comes with an answer, not in it, is as good. */
  const told = (answers: string[], additional: string[] = []): HeardMessage => {
    const counts = [0, 0x8400, 0, answers.length, 0, additional.length];
    const read = readMessage(
      hex(...counts.map((count) => count.toString(16).padStart(4, "0")), ...answers, ...additional),
    );
    expect(read).toBeDefined();
    return read as HeardMessage;
  };
  let found: StorageFound;
  beforeEach(() => {
    found = new StorageFound(OURS, "255.255.255.0");
  });

  it("is found when everything about it comes at once, by the name it is given", () => {
    const missing = found.hear(
      told(
        [pointer("Church NAS")],
        [service("Church NAS", "church-nas"), address("Church-NAS", "192.168.1.40")],
      ),
    );
    expect(missing).toEqual([]);
    expect(found.servers).toEqual([{ address: "192.168.1.40", name: "Church NAS" }]);
  });

  it("is asked about until its address is known", () => {
    expect(found.hear(told([pointer("Büro Nr. 2")]))).toEqual([
      {
        labels: [Buffer.from("Büro Nr. 2").toString("latin1"), "_smb", "_tcp", "local"],
        type: 33,
      },
    ]);
    expect(found.servers).toEqual([]);
    expect(found.hear(told([service("Büro Nr. 2", "nas")]))).toEqual([
      { labels: ["nas", "local"], type: A },
    ]);
    expect(found.hear(told([address("nas", "192.168.1.41")]))).toEqual([]);
    expect(found.servers).toEqual([{ address: "192.168.1.41", name: "Büro Nr. 2" }]);
  });

  it("is not this server, one on another network, one that is leaving, or anything else", () => {
    const all = (shown: string, at: string, ttl?: string) => [
      ...[pointer(shown, ttl), service(shown, shown), address(shown, at)],
    ];
    found.hear(told(all("ours", OURS)));
    found.hear(told(all("docker", "172.17.0.2")));
    found.hear(told(all("leaving", "192.168.1.42", "00000000")));
    found.hear(told([row(name("_ipp", "_tcp", "local"), "000c", name("printer", "local"))]));
    found.hear(told([service("never-announced", "x"), address("x", "192.168.1.43")]));
    expect(found.servers).toEqual([]);
  });

  it("is listed once for each address, by name", () => {
    for (const [shown, at] of [
      ["vault", "192.168.1.51"],
      ["Archive", "192.168.1.50"],
      ["vault", "192.168.1.51"],
    ] as const) {
      found.hear(told([pointer(shown), service(shown, shown), address(shown, at)]));
    }
    expect(found.servers.map((server) => server.name)).toEqual(["Archive", "vault"]);
  });

  it("is listed with every address its name has here, whichever came last", () => {
    found.hear(told([pointer("NAS"), service("NAS", "nas"), address("nas", "192.168.1.40")]));
    found.hear(told([address("nas", "192.168.1.41"), address("nas", "172.17.0.1")]));
    expect(found.servers).toEqual([
      { address: "192.168.1.40", name: "NAS" },
      { address: "192.168.1.41", name: "NAS" },
    ]);
  });
});

describe("the network", () => {
  it("is the one the address is on, and no other", () => {
    expect(onNetwork(OURS, "255.255.255.0", "192.168.1.200")).toBe(true);
    expect(onNetwork(OURS, "255.255.255.0", "192.168.2.20")).toBe(false);
    expect(onNetwork("172.20.3.4", "255.255.0.0", "172.20.250.1")).toBe(true);
    expect(onNetwork("200.1.1.1", "255.255.255.0", "201.1.1.1")).toBe(false);
  });

  const four = (address: string) => ({ address, family: "IPv4", netmask: "255.255.255.0" });
  const six = (address: string) => ({ address, family: "IPv6", netmask: "ffff:ffff:ffff:ffff::" });
  const interfaces = (all: Record<string, object[]>) => all as typeof host.interfaces;

  it("is one interface's, whose IPv6 addresses alone are this host's own there", () => {
    const all = interfaces({
      eth0: [four("192.168.1.10"), six("fe80::10"), six("fd00:1:2::10")],
      // A second IPv4 address of eth0's, as some systems list it.
      "eth0:1": [four(OURS)],
      eth1: [four("10.0.0.5"), six(OWN6)],
      eth2: [four("10.0.1.5")],
    });
    const first = { addresses6: ["fe80::10", "fd00:1:2::10"], name: "eth0" };
    expect(interfaceOf("192.168.1.10", all)).toEqual(first);
    expect(interfaceOf(OURS, all)).toEqual(first);
    expect(interfaceOf("10.0.0.5", all)).toEqual({ addresses6: [OWN6], name: "eth1" });
    expect(interfaceOf("10.0.1.5", all)).toEqual({ addresses6: [], name: "eth2" });
    expect(interfaceOf(OTHER, all)).toEqual({ addresses6: [], name: undefined });
  });

  it("has another device's address there, although this host has the same one on another link", async () => {
    const asked = async () => [...(await askNetwork(OURS, ["church.local"], 10)).values()][0];
    host.says = [{ bytes: reply6(OWN6), from: { address: `${OWN6}%eth0`, port: 5353 } }];
    host.interfaces = interfaces({ eth0: [four(OURS), six("fe80::10")], eth1: [six(OWN6)] });
    expect(await asked()).toEqual(new Set([OWN6]));
    // On the same link it is this host itself.
    host.interfaces = interfaces({ eth0: [six(OWN6)], "eth0:1": [four(OURS)] });
    expect(await asked()).toEqual(new Set());
  });
});
