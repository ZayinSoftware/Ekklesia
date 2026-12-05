import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import tls from "node:tls";
import { promisify } from "node:util";
import { SMTPServer } from "smtp-server";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createMailProviderConfig, type MailProviderConfig } from "../src/mail/config.js";
import { validateMailMessage } from "../src/mail/message.js";
import {
  classifyMailAddress,
  createMailDeadline,
  deriveInternalMailNetworks,
  type MailHostLookup,
  type MailNetwork,
  mailFailureRefusal,
  mailFailureWasConnected,
  openMailConnection,
  parseMailAddress,
  resolveMailHost,
} from "../src/mail/outbound.js";
import type { MailProvider } from "../src/mail/provider.js";
import { createSmtpMailProvider } from "../src/mail/smtp-provider.js";

/**
 * The outbound restrictions and the bounded transport (ADR 0107, D7).
 *
 * The classifier is tested as a table, because its whole value is that IPv4, IPv6 and IPv4-mapped
 * IPv6 agree. The transport is tested on the wire, against in-process servers: that Nodemailer never
 * resolves the relay's name, that every address is checked before any is tried, that TLS still
 * checks the certificate against the configured name while connecting to an address, and that the
 * deadline really closes the connection rather than leaving a send running in the background.
 * Nothing here reaches the internet.
 */

const run = promisify(execFile);

function network(cidr: string): MailNetwork {
  const [address = "", prefix = ""] = cidr.split("/");
  const parsed = parseMailAddress(address);
  if (parsed === undefined) {
    throw new Error("bad test network");
  }
  return { ...parsed, prefix: Number(prefix) };
}

const fixedLookup =
  (answers: Readonly<Record<string, readonly string[]>>, calls: string[] = []): MailHostLookup =>
  async (host) => {
    calls.push(host);
    const addresses = answers[host];
    if (addresses === undefined) {
      throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
    }
    return addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  };

describe("the address classifier", () => {
  it.each([
    ["0.0.0.0", "unspecified"],
    ["0.1.2.3", "unspecified"],
    ["127.0.0.1", "loopback"],
    ["127.255.0.9", "loopback"],
    ["169.254.169.254", "link-local"],
    ["224.0.0.1", "multicast"],
    ["239.255.255.250", "multicast"],
    ["240.0.0.1", "reserved"],
    ["255.255.255.255", "reserved"],
    ["::", "unspecified"],
    ["::1", "loopback"],
    ["fe80::1", "link-local"],
    ["fe80::1%eth0", "link-local"],
    ["febf::1", "link-local"],
    ["fec0::1", "reserved"],
    ["ff02::1", "multicast"],
    ["::7f00:1", "ipv4-compatible"],
    ["::127.0.0.1", "ipv4-compatible"],
  ])("refuses %s as %s", (address, refusal) => {
    expect(classifyMailAddress(address)).toBe(refusal);
  });

  it.each([
    // The same IPv4 hosts written as IPv6: mapped, mapped in hex, NAT64, and 6to4.
    ["::ffff:127.0.0.1", "loopback"],
    ["::ffff:7f00:1", "loopback"],
    ["::FFFF:169.254.169.254", "link-local"],
    ["64:ff9b::7f00:1", "loopback"],
    ["64:ff9b::a9fe:a9fe", "link-local"],
    ["2002:7f00:1::1", "loopback"],
    ["::ffff:0.0.0.0", "unspecified"],
    ["::ffff:224.0.0.1", "multicast"],
  ])("judges %s by the IPv4 address it carries (%s)", (address, refusal) => {
    expect(classifyMailAddress(address)).toBe(refusal);
  });

  it.each([
    "10.0.0.25",
    "172.16.4.2",
    "192.168.1.10",
    "100.64.0.7",
    "192.0.2.25",
    "fd00::25",
    "fc00::1",
    "2001:db8::25",
    "::ffff:192.168.1.10",
    "64:ff9b::c000:219",
  ])("allows %s: LAN relays and public addresses stay reachable", (address) => {
    expect(classifyMailAddress(address)).toBeUndefined();
  });

  it("refuses anything that is not an address literal", () => {
    expect(classifyMailAddress("relay.example.org")).toBe("reserved");
    expect(classifyMailAddress("1.2.3")).toBe("reserved");
    expect(classifyMailAddress("1.2.3.256")).toBe("reserved");
    expect(classifyMailAddress("01.2.3.4")).toBe("reserved");
  });

  it("refuses the installation's internal networks in every spelling", () => {
    const internal = [network("172.18.0.0/16"), network("fd12:3456::/64")];
    expect(classifyMailAddress("172.18.5.5", internal)).toBe("internal-network");
    expect(classifyMailAddress("::ffff:172.18.5.5", internal)).toBe("internal-network");
    expect(classifyMailAddress("::ffff:ac12:505", internal)).toBe("internal-network");
    expect(classifyMailAddress("64:ff9b::ac12:505", internal)).toBe("internal-network");
    expect(classifyMailAddress("fd12:3456::9", internal)).toBe("internal-network");
    expect(classifyMailAddress("172.19.0.1", internal)).toBeUndefined();
    expect(classifyMailAddress("fd12:3457::9", internal)).toBeUndefined();
  });
});

describe("the internal networks, derived from trusted configuration", () => {
  // The reference deployment with the ingress overlay: the database on `data`, object storage on
  // `storage` and `ingress`, and the API on all three plus `egress`.
  const interfaces = () => ({
    eth0: [
      {
        address: "172.18.0.5",
        cidr: "172.18.0.5/16",
        family: "IPv4" as const,
        internal: false,
        mac: "",
        netmask: "255.255.0.0",
      },
    ],
    eth1: [
      {
        address: "172.19.0.4",
        cidr: "172.19.0.4/16",
        family: "IPv4" as const,
        internal: false,
        mac: "",
        netmask: "255.255.0.0",
      },
    ],
    eth2: [
      {
        address: "10.249.220.7",
        cidr: "10.249.220.7/24",
        family: "IPv4" as const,
        internal: false,
        mac: "",
        netmask: "255.255.255.0",
      },
    ],
    eth3: [
      {
        address: "172.20.0.2",
        cidr: "172.20.0.2/16",
        family: "IPv4" as const,
        internal: false,
        mac: "",
        netmask: "255.255.0.0",
      },
    ],
    lo: [
      {
        address: "127.0.0.1",
        cidr: "127.0.0.1/8",
        family: "IPv4" as const,
        internal: true,
        mac: "",
        netmask: "255.0.0.0",
      },
    ],
  });
  const lookup = fixedLookup({
    "object-storage": ["172.19.0.3", "10.249.220.5"],
    postgres: ["172.18.0.2"],
  });

  it("refuses every network the API shares with the database or object storage, and no other", async () => {
    const internal = await deriveInternalMailNetworks(["postgres", "object-storage"], {
      interfaces,
      lookup,
      timeoutMs: 1_000,
    });
    expect(classifyMailAddress("172.18.0.2", internal)).toBe("internal-network");
    expect(classifyMailAddress("172.18.200.1", internal)).toBe("internal-network");
    expect(classifyMailAddress("172.19.0.1", internal)).toBe("internal-network");
    expect(classifyMailAddress("10.249.220.254", internal)).toBe("internal-network");
    // The egress bridge, its gateway (the host), and the LAN stay allowed.
    expect(classifyMailAddress("172.20.0.1", internal)).toBeUndefined();
    expect(classifyMailAddress("192.168.1.10", internal)).toBeUndefined();
  });

  it("adds nothing for a Unix socket, and fails closed for a name it cannot resolve", async () => {
    await expect(
      deriveInternalMailNetworks(["/var/run/postgresql", ""], {
        interfaces,
        lookup,
        timeoutMs: 1_000,
      }),
    ).resolves.toEqual([]);
    await expect(
      deriveInternalMailNetworks(["missing-database"], { interfaces, lookup, timeoutMs: 1_000 }),
    ).rejects.toMatchObject({ code: "MAIL_PROVIDER_UNAVAILABLE" });
  });
});

describe("bounded resolution", () => {
  it("gives up on a resolver that never answers", async () => {
    const startedAt = Date.now();
    await expect(
      resolveMailHost("relay.example.org", {
        lookup: () => new Promise(() => undefined),
        timeoutMs: 150,
      }),
    ).rejects.toMatchObject({ code: "MAIL_PROVIDER_UNAVAILABLE" });
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });

  it("returns an address literal without resolving it", async () => {
    const calls: string[] = [];
    await expect(
      resolveMailHost("192.0.2.25", { lookup: fixedLookup({}, calls), timeoutMs: 150 }),
    ).resolves.toEqual(["192.0.2.25"]);
    expect(calls).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// On the wire
// ---------------------------------------------------------------------------------------------

const servers: Array<() => Promise<void>> = [];
const providers: MailProvider[] = [];

afterEach(async () => {
  for (const provider of providers.splice(0)) {
    await provider.close().catch(() => undefined);
  }
  for (const close of servers.splice(0)) {
    await close().catch(() => undefined);
  }
});

interface Listener {
  readonly port: number;
  readonly connections: number;
}

async function listen(server: Server, host = "127.0.0.1"): Promise<number> {
  const sockets = new Set<Socket>();
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  servers.push(async () => {
    for (const socket of sockets) {
      socket.destroy();
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return (server.address() as AddressInfo).port;
}

function countingServer(): Promise<Listener> & { readonly state: { connections: number } } {
  const state = { connections: 0 };
  const server = createServer((socket) => {
    state.connections += 1;
    socket.destroy();
  });
  const promise = listen(server).then((port) => ({
    get connections() {
      return state.connections;
    },
    port,
  }));
  return Object.assign(promise, { state });
}

interface Captured {
  readonly to: readonly string[];
}

async function smtpServer(
  options: { readonly key?: string; readonly cert?: string; readonly secure?: boolean } = {},
): Promise<{ readonly port: number; readonly captured: Captured[] }> {
  const captured: Captured[] = [];
  const server = new SMTPServer({
    authOptional: true,
    hideSTARTTLS: options.cert === undefined,
    onData(stream, session, callback) {
      stream.on("data", () => undefined);
      stream.on("end", () => {
        captured.push({ to: session.envelope.rcptTo.map((entry) => entry.address) });
        callback();
      });
    },
    ...(options.key === undefined ? {} : { key: options.key }),
    ...(options.cert === undefined ? {} : { cert: options.cert }),
    ...(options.secure === undefined ? {} : { secure: options.secure }),
  });
  // A refused certificate makes the client hang up mid-handshake, which the server reports as an
  // error of its own. That is the expected outcome here, not a failure of the harness.
  server.on("error", () => undefined);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { captured, port: (server.server.address() as AddressInfo).port };
}

function devConfig(host: string, port: number, overrides: Record<string, unknown> = {}) {
  const built = createMailProviderConfig(
    {
      fromAddress: "noreply@example.org",
      host,
      port,
      security: "plaintext",
      ...overrides,
    },
    { environment: "development" },
  );
  if (!built) {
    throw new Error("invalid test configuration");
  }
  return built;
}

function tracked(
  config: MailProviderConfig,
  ...rest: Parameters<typeof createSmtpMailProvider> extends [unknown, ...infer R] ? R : never
): MailProvider {
  const created = createSmtpMailProvider(config, ...rest);
  providers.push(created);
  return created;
}

const message = () =>
  validateMailMessage({ subject: "Notice", text: "Body.", to: "person@example.org" });

describe("the connection Core opens", () => {
  it("resolves the relay's name once, itself, and Nodemailer never resolves it", async () => {
    const relay = await smtpServer();
    const calls: string[] = [];
    // `relay.test` resolves nowhere but in this lookup, so a second, unchecked resolution by
    // Nodemailer could only fail the send.
    const mail = tracked(
      devConfig("relay.test", relay.port),
      {},
      { lookup: fixedLookup({ "relay.test": ["127.0.0.1"] }, calls) },
    );
    await mail.send(message());
    expect(relay.captured).toHaveLength(1);
    expect(calls).toEqual(["relay.test"]);
  });

  it("checks every resolved address before trying any, and refuses the name if one is refused", async () => {
    const listener = await countingServer();
    const deadline = createMailDeadline(5_000, () => false);
    const failure = await openMailConnection({
      connectTimeoutMs: 1_000,
      deadline,
      dnsTimeoutMs: 1_000,
      host: "relay.test",
      lookup: fixedLookup({ "relay.test": ["192.0.2.25", "127.0.0.1"] }),
      port: listener.port,
      rules: { internalNetworks: async () => [] },
    }).catch((error: unknown) => error);
    deadline.dispose();
    expect(failure).toMatchObject({ code: "MAIL_PROVIDER_UNAVAILABLE" });
    expect(mailFailureRefusal(failure)).toBe("loopback");
    expect(mailFailureWasConnected(failure)).toBe(false);
    expect(listener.connections).toBe(0);
  });

  it("refuses an internal network through the provider, without connecting", async () => {
    const listener = await countingServer();
    const mail = tracked(
      devConfig("relay.test", listener.port),
      {},
      {
        addressRules: { internalNetworks: async () => [network("10.249.220.0/24")] },
        lookup: fixedLookup({ "relay.test": ["10.249.220.9"] }),
      },
    );
    const failure = await mail.send(message()).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "MAIL_PROVIDER_UNAVAILABLE" });
    expect(mailFailureRefusal(failure)).toBe("internal-network");
    expect(listener.connections).toBe(0);
  });

  it("fails closed when the internal networks cannot be derived", async () => {
    const listener = await countingServer();
    const mail = tracked(
      devConfig("relay.test", listener.port),
      {},
      {
        addressRules: {
          internalNetworks: async () => {
            throw new Error("database host did not resolve");
          },
        },
        lookup: fixedLookup({ "relay.test": ["192.0.2.25"] }),
      },
    );
    await expect(mail.send(message())).rejects.toMatchObject({
      code: "MAIL_PROVIDER_UNAVAILABLE",
    });
    expect(listener.connections).toBe(0);
  });

  it("falls back only to another checked address, after a failed connect", async () => {
    const relay = await smtpServer();
    // The relay listens on 127.0.0.1 only, so 127.0.0.2 refuses the connection.
    const mail = tracked(
      devConfig("relay.test", relay.port),
      {},
      { lookup: fixedLookup({ "relay.test": ["127.0.0.2", "127.0.0.1"] }) },
    );
    await mail.send(message());
    expect(relay.captured).toHaveLength(1);
  });

  it("says a refused connection never connected", async () => {
    const mail = tracked(devConfig("127.0.0.1", 1));
    const failure = await mail.send(message()).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "MAIL_PROVIDER_UNAVAILABLE" });
    expect(mailFailureWasConnected(failure)).toBe(false);
  });
});

describe("the deadline", () => {
  it("destroys the connection mid-DATA, so the send cannot continue in the background", async () => {
    const events: { closedAt?: number; lastByteAt?: number; messages: number } = { messages: 0 };
    // Speaks just enough SMTP to accept a message's data and then never acknowledge it.
    const server = createServer((socket) => {
      socket.on("error", () => undefined);
      socket.write("220 relay.invalid ESMTP\r\n");
      let buffer = "";
      let inData = false;
      socket.on("data", (chunk: Buffer) => {
        events.lastByteAt = Date.now();
        buffer += chunk.toString("utf8");
        if (inData) {
          if (buffer.includes("\r\n.\r\n")) {
            // The message is complete, and the relay never says so: a lost acknowledgement.
            events.messages += 1;
          }
          return;
        }
        let index = buffer.indexOf("\r\n");
        while (index !== -1 && !inData) {
          const line = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          const verb = (line.split(" ")[0] ?? "").toUpperCase();
          if (verb === "EHLO" || verb === "HELO") {
            socket.write("250-relay.invalid\r\n250 OK\r\n");
          } else if (verb === "DATA") {
            inData = true;
            socket.write("354 Go ahead\r\n");
          } else {
            socket.write("250 OK\r\n");
          }
          index = buffer.indexOf("\r\n");
        }
      });
      socket.on("close", () => {
        events.closedAt = Date.now();
      });
    });
    const port = await listen(server);
    const mail = tracked(devConfig("127.0.0.1", port), {
      greetingTimeoutMs: 5_000,
      sendDeadlineMs: 400,
      socketTimeoutMs: 30_000,
    });

    const startedAt = Date.now();
    const failure = await mail.send(message()).catch((error: unknown) => error);
    const rejectedAt = Date.now();

    expect(failure).toMatchObject({ code: "MAIL_PROVIDER_UNAVAILABLE" });
    // It had connected, so a test message would record this attempt's outcome as unknown.
    expect(mailFailureWasConnected(failure)).toBe(true);
    expect(rejectedAt - startedAt).toBeLessThan(2_000);

    await new Promise((resolve) => setTimeout(resolve, 300));
    // The relay saw the connection close at the deadline, and nothing arrived after it.
    expect(events.closedAt).toBeDefined();
    expect((events.closedAt ?? 0) - rejectedAt).toBeLessThan(250);
    expect(events.lastByteAt ?? 0).toBeLessThanOrEqual(events.closedAt ?? 0);
  });
});

describe("TLS while connecting to an address", () => {
  let directory = "";
  let key = "";
  let cert = "";
  let ca = "";
  const defaults = tls.getCACertificates("default");

  // P-256 keys, not RSA: RSA key generation is a random search whose time grew past the hook's
  // default bound on a busy CI runner; a P-256 key is generated in milliseconds, whatever the load.
  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "ekklesia-mail-tls-"));
    const openssl = (args: readonly string[]) => run("openssl", [...args], { cwd: directory });
    await openssl([
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      "ca.key",
      "-out",
      "ca.crt",
      "-days",
      "2",
      "-subj",
      "/CN=Test mail CA",
    ]);
    await openssl([
      "req",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      "relay.key",
      "-out",
      "relay.csr",
      "-subj",
      "/CN=relay.test",
    ]);
    await run(
      "sh",
      [
        "-c",
        "printf 'subjectAltName=DNS:relay.test\\n' > ext.cnf && openssl x509 -req -in relay.csr -CA ca.crt -CAkey ca.key -CAcreateserial -out relay.crt -days 2 -extfile ext.cnf",
      ],
      { cwd: directory },
    );
    key = await readFile(path.join(directory, "relay.key"), "utf8");
    cert = await readFile(path.join(directory, "relay.crt"), "utf8");
    ca = await readFile(path.join(directory, "ca.crt"), "utf8");
    tls.setDefaultCACertificates([...defaults, ca]);
  }, 60_000);

  afterAll(async () => {
    tls.setDefaultCACertificates(defaults);
    await rm(directory, { force: true, recursive: true });
  });

  it("verifies the certificate against the configured name for implicit TLS", async () => {
    const relay = await smtpServer({ cert, key, secure: true });
    const lookup = fixedLookup({ "other.test": ["127.0.0.1"], "relay.test": ["127.0.0.1"] });

    const right = tracked(
      devConfig("relay.test", relay.port, { security: "implicit-tls" }),
      {},
      { lookup },
    );
    await right.send(message());
    expect(relay.captured).toHaveLength(1);

    // Same address, a name the certificate doesn't cover: refused, and nothing is delivered.
    const wrong = tracked(
      devConfig("other.test", relay.port, { security: "implicit-tls" }),
      {},
      { lookup },
    );
    await expect(wrong.send(message())).rejects.toBeInstanceOf(Error);
    expect(relay.captured).toHaveLength(1);
  });

  it("verifies the certificate against the configured name after STARTTLS", async () => {
    const relay = await smtpServer({ cert, key });
    const lookup = fixedLookup({ "other.test": ["127.0.0.1"], "relay.test": ["127.0.0.1"] });

    const right = tracked(
      devConfig("relay.test", relay.port, { security: "starttls" }),
      {},
      { lookup },
    );
    await right.send(message());
    expect(relay.captured).toHaveLength(1);

    const wrong = tracked(
      devConfig("other.test", relay.port, { security: "starttls" }),
      {},
      { lookup },
    );
    await expect(wrong.send(message())).rejects.toBeInstanceOf(Error);
    expect(relay.captured).toHaveLength(1);
  });
});
