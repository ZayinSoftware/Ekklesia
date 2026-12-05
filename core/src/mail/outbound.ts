import { lookup as dnsLookup } from "node:dns";
import { isIP, Socket } from "node:net";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import { MailError } from "./message.js";

/**
 * Where an SMTP connection may go, and how it gets there (ADR 0107, D7).
 *
 * Core opens every SMTP connection itself: it resolves the relay's name once, with a deadline, checks
 * **every** address the name resolves to, connects to one exact checked address, and hands that
 * socket to Nodemailer. Nodemailer never resolves the name, so it can never resolve it again, prefer
 * an address nobody checked, or fall back to one. TLS still verifies the certificate against the
 * configured name, because the transport passes it as the TLS server name.
 *
 * The address rules apply to Dashboard-configured mail only. Host-configured mail is the operator's
 * trusted choice, made on the server, so it takes the same bounded transport with no address rules.
 *
 * **These are application-level outbound restrictions, not network isolation.** They stop Dashboard
 * mail from pointing the API at its own database, its object storage, loopback, or a cloud metadata
 * address. They do not stop it reaching the LAN, the internet, or a service on the host through the
 * egress bridge's gateway: an on-premises relay has to stay reachable (docs/development/email.md).
 */

/** Why an address was refused. Never shown to a browser: callers see `MAIL_PROVIDER_UNAVAILABLE`. */
export type MailAddressRefusal =
  | "unspecified"
  | "loopback"
  | "link-local"
  | "multicast"
  | "reserved"
  | "ipv4-compatible"
  | "internal-network";

/** One network, as the classifier compares it: an address family, its bytes and a prefix length. */
export interface MailNetwork {
  readonly family: 4 | 6;
  readonly bytes: Uint8Array;
  readonly prefix: number;
}

/**
 * A mail failure that also says where it happened. The code stays in the closed set, and the message
 * is the code's fixed text; the two extra facts hold no host, address, or server text.
 *
 * - `connected` is whether a TCP connection to the relay was ever open. A test message that failed
 *   without one was certainly not sent; one that failed after it may have been (ADR 0107).
 * - `refusal` is set only when the address rules refused the relay. Doctor, which only the operator
 *   runs, names it; the API never returns it.
 */
export class MailTransportError extends MailError {
  constructor(
    code: ConstructorParameters<typeof MailError>[0],
    facts: {
      readonly connected: boolean;
      readonly refusal?: MailAddressRefusal;
    },
  ) {
    // `MailError` freezes itself, so the two facts live beside it rather than on it.
    super(code);
    MAIL_TRANSPORT_FACTS.set(this, {
      connected: facts.connected,
      refusal: facts.refusal,
    });
  }

  get connected(): boolean {
    return MAIL_TRANSPORT_FACTS.get(this)?.connected ?? true;
  }

  get refusal(): MailAddressRefusal | undefined {
    return MAIL_TRANSPORT_FACTS.get(this)?.refusal;
  }
}

const MAIL_TRANSPORT_FACTS = new WeakMap<
  MailTransportError,
  {
    readonly connected: boolean;
    readonly refusal: MailAddressRefusal | undefined;
  }
>();

/** Whether the relay was ever connected for this failure; `true` when the error cannot say. */
export function mailFailureWasConnected(error: unknown): boolean {
  return error instanceof MailTransportError ? error.connected : true;
}

/** The address rule that refused the relay, for Doctor's operator-facing line. */
export function mailFailureRefusal(error: unknown): MailAddressRefusal | undefined {
  return error instanceof MailTransportError ? error.refusal : undefined;
}

// ---------------------------------------------------------------------------------------------
// Address parsing and classification
// ---------------------------------------------------------------------------------------------

function parseIpv4(text: string): Uint8Array | undefined {
  const parts = text.split(".");
  if (parts.length !== 4) {
    return undefined;
  }
  const bytes = new Uint8Array(4);
  for (const [index, part] of parts.entries()) {
    if (!/^(?:0|[1-9][0-9]{0,2})$/u.test(part)) {
      return undefined;
    }
    const value = Number(part);
    if (value > 255) {
      return undefined;
    }
    bytes[index] = value;
  }
  return bytes;
}

function parseIpv6(text: string): Uint8Array | undefined {
  // A zone (`fe80::1%eth0`) names an interface, not an address: the address is what is classified.
  const zone = text.indexOf("%");
  let address = (zone === -1 ? text : text.slice(0, zone)).toLowerCase();
  // A trailing dotted IPv4 part (`::ffff:192.0.2.1`) becomes two hextets.
  const lastColon = address.lastIndexOf(":");
  if (address.includes(".", lastColon)) {
    const ipv4 = parseIpv4(address.slice(lastColon + 1));
    if (ipv4 === undefined) {
      return undefined;
    }
    const high = ((ipv4[0] ?? 0) << 8) | (ipv4[1] ?? 0);
    const low = ((ipv4[2] ?? 0) << 8) | (ipv4[3] ?? 0);
    address = `${address.slice(0, lastColon + 1)}${high.toString(16)}:${low.toString(16)}`;
  }
  const halves = address.split("::");
  if (halves.length > 2) {
    return undefined;
  }
  const head = halves[0] === "" ? [] : (halves[0] ?? "").split(":");
  const tail = halves.length === 2 ? (halves[1] === "" ? [] : (halves[1] ?? "").split(":")) : [];
  const missing = 8 - head.length - tail.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) {
    return undefined;
  }
  const groups = [
    ...head,
    ...Array.from({ length: halves.length === 2 ? missing : 0 }, () => "0"),
    ...tail,
  ];
  if (groups.length !== 8) {
    return undefined;
  }
  const bytes = new Uint8Array(16);
  for (const [index, group] of groups.entries()) {
    if (!/^[0-9a-f]{1,4}$/u.test(group)) {
      return undefined;
    }
    const value = Number.parseInt(group, 16);
    bytes[index * 2] = value >> 8;
    bytes[index * 2 + 1] = value & 0xff;
  }
  return bytes;
}

/** An address as the classifier sees it, or `undefined` for anything that is not an IP literal. */
export function parseMailAddress(
  text: string,
): { readonly family: 4 | 6; readonly bytes: Uint8Array } | undefined {
  const family = isIP(text);
  if (family === 4) {
    const bytes = parseIpv4(text);
    return bytes === undefined ? undefined : { bytes, family: 4 };
  }
  if (family === 6) {
    const bytes = parseIpv6(text);
    return bytes === undefined ? undefined : { bytes, family: 6 };
  }
  return undefined;
}

function prefixMatches(bytes: Uint8Array, network: Uint8Array, prefix: number): boolean {
  const whole = Math.floor(prefix / 8);
  for (let index = 0; index < whole; index += 1) {
    if (bytes[index] !== network[index]) {
      return false;
    }
  }
  const rest = prefix % 8;
  if (rest === 0) {
    return true;
  }
  const mask = (0xff << (8 - rest)) & 0xff;
  return ((bytes[whole] ?? 0) & mask) === ((network[whole] ?? 0) & mask);
}

function v6(text: string): Uint8Array {
  const bytes = parseIpv6(text);
  if (bytes === undefined) {
    throw new Error("invalid constant");
  }
  return bytes;
}

const MAPPED = v6("::ffff:0:0");
const NAT64 = v6("64:ff9b::");
const SIX_TO_FOUR = v6("2002::");
const COMPATIBLE = v6("::");

/**
 * The IPv4 address an IPv6 address carries, when it is one of the forms that reach an IPv4 host:
 * IPv4-mapped (`::ffff:a.b.c.d`), NAT64 (`64:ff9b::/96`), or 6to4 (`2002:aabb:ccdd::/48`). Each is
 * judged by that IPv4 address, so the same host is refused or allowed whichever way it is written.
 */
function embeddedIpv4(bytes: Uint8Array): Uint8Array | undefined {
  if (prefixMatches(bytes, MAPPED, 96) || prefixMatches(bytes, NAT64, 96)) {
    return bytes.slice(12, 16);
  }
  if (prefixMatches(bytes, SIX_TO_FOUR, 16)) {
    return bytes.slice(2, 6);
  }
  return undefined;
}

function classifyIpv4(bytes: Uint8Array): MailAddressRefusal | undefined {
  const first = bytes[0] ?? 0;
  const second = bytes[1] ?? 0;
  if (first === 0) {
    return "unspecified";
  }
  if (first === 127) {
    return "loopback";
  }
  if (first === 169 && second === 254) {
    return "link-local";
  }
  if (first >= 224 && first <= 239) {
    return "multicast";
  }
  // 240.0.0.0/4, which includes the limited broadcast address 255.255.255.255.
  if (first >= 240) {
    return "reserved";
  }
  return undefined;
}

function classifyIpv6(bytes: Uint8Array): MailAddressRefusal | undefined {
  if (bytes.every((byte) => byte === 0)) {
    return "unspecified";
  }
  if (bytes.slice(0, 15).every((byte) => byte === 0) && bytes[15] === 1) {
    return "loopback";
  }
  if (prefixMatches(bytes, COMPATIBLE, 96)) {
    // Deprecated IPv4-compatible addresses (RFC 4291 §2.5.5.1): nothing legitimate uses them.
    return "ipv4-compatible";
  }
  const first = bytes[0] ?? 0;
  const second = bytes[1] ?? 0;
  // fe80::/10 link-local, and fec0::/10, the deprecated site-local range.
  if (first === 0xfe && (second & 0xc0) === 0x80) {
    return "link-local";
  }
  if (first === 0xfe && (second & 0xc0) === 0xc0) {
    return "reserved";
  }
  if (first === 0xff) {
    return "multicast";
  }
  return undefined;
}

/**
 * Normalizes an address to the form the rules compare: an IPv6 address that carries an IPv4 address
 * becomes that IPv4 address.
 */
function normalized(parsed: { readonly family: 4 | 6; readonly bytes: Uint8Array }): {
  readonly family: 4 | 6;
  readonly bytes: Uint8Array;
} {
  if (parsed.family === 6) {
    const carried = embeddedIpv4(parsed.bytes);
    if (carried !== undefined) {
      return { bytes: carried, family: 4 };
    }
  }
  return parsed;
}

/**
 * Whether Dashboard mail may connect to `address`, judged against the fixed special-purpose ranges
 * and the installation's own internal networks. Returns the reason when it may not. Anything that is
 * not an IP literal is refused as reserved: only resolved addresses are ever judged.
 */
export function classifyMailAddress(
  address: string,
  internalNetworks: readonly MailNetwork[] = [],
): MailAddressRefusal | undefined {
  const parsed = parseMailAddress(address);
  if (parsed === undefined) {
    return "reserved";
  }
  if (parsed.family === 6) {
    // The IPv6 form's own ranges first: `::ffff:127.0.0.1` is caught below as IPv4 loopback, but
    // `::1` and `fe80::` have no IPv4 equivalent.
    const own = embeddedIpv4(parsed.bytes) === undefined ? classifyIpv6(parsed.bytes) : undefined;
    if (own !== undefined) {
      return own;
    }
  }
  const candidate = normalized(parsed);
  if (candidate.family === 4) {
    const special = classifyIpv4(candidate.bytes);
    if (special !== undefined) {
      return special;
    }
  }
  for (const network of internalNetworks) {
    if (
      network.family === candidate.family &&
      prefixMatches(candidate.bytes, network.bytes, network.prefix)
    ) {
      return "internal-network";
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Bounded resolution, and the installation's internal networks
// ---------------------------------------------------------------------------------------------

export type MailHostLookup = (
  host: string,
) => Promise<readonly { readonly address: string; readonly family: number }[]>;

/** Node's resolver, which honours `/etc/hosts` (Compose's `extra_hosts`), IPv4 first. */
export const systemMailHostLookup: MailHostLookup = (host) =>
  new Promise((resolve, reject) => {
    dnsLookup(host, { all: true, order: "ipv4first" }, (error, addresses) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(addresses);
    });
  });

/**
 * Resolves `host` within `timeoutMs`, or fails with `MAIL_PROVIDER_UNAVAILABLE`.
 *
 * `dns.lookup` cannot be cancelled, so a lookup that outlives the deadline finishes in the
 * background and its answer is ignored: nothing ever connects on it. An IP literal is its own answer.
 */
export async function resolveMailHost(
  host: string,
  options: { readonly timeoutMs: number; readonly lookup?: MailHostLookup },
): Promise<readonly string[]> {
  if (isIP(host) !== 0) {
    return [host];
  }
  const lookup = options.lookup ?? systemMailHostLookup;
  let timer: NodeJS.Timeout | undefined;
  try {
    const answers = await Promise.race([
      lookup(host),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(
            new MailTransportError("MAIL_PROVIDER_UNAVAILABLE", {
              connected: false,
            }),
          );
        }, options.timeoutMs);
      }),
    ]);
    const addresses = answers
      .map((answer) => answer.address)
      .filter((address) => isIP(address) !== 0);
    if (addresses.length === 0) {
      throw new MailTransportError("MAIL_PROVIDER_UNAVAILABLE", {
        connected: false,
      });
    }
    return [...new Set(addresses)];
  } catch (error) {
    if (error instanceof MailTransportError) {
      throw error;
    }
    throw new MailTransportError("MAIL_PROVIDER_UNAVAILABLE", {
      connected: false,
    });
  } finally {
    clearTimeout(timer);
  }
}

function networkOf(info: NetworkInterfaceInfo): MailNetwork | undefined {
  const [address, prefixText] = info.cidr?.split("/") ?? [];
  const parsed = address === undefined ? undefined : parseMailAddress(address);
  const prefix = Number(prefixText);
  if (parsed === undefined || !Number.isInteger(prefix)) {
    return undefined;
  }
  return { bytes: parsed.bytes, family: parsed.family, prefix };
}

/**
 * The installation's internal networks, derived from **trusted deployment configuration** rather than
 * from any assumed subnet (ADR 0107, D7).
 *
 * `hosts` are the database's host (from `DATABASE_URL`) and the object-storage endpoint's host, both
 * from the API's own host configuration. Each is resolved, and the result is each of those addresses
 * plus every subnet of this process's own network interfaces that holds one of them. In the
 * reference deployment that is the `data` and `storage` networks, and any ingress or edge network
 * the proxy overlays add, because object storage joins it too. A host that is not a network name (a
 * Unix socket path) adds nothing; one that cannot be resolved fails closed.
 */
export async function deriveInternalMailNetworks(
  hosts: readonly string[],
  options: {
    readonly timeoutMs: number;
    readonly lookup?: MailHostLookup;
    readonly interfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
  },
): Promise<readonly MailNetwork[]> {
  const interfaces = Object.values((options.interfaces ?? networkInterfaces)())
    .flatMap((entries) => entries ?? [])
    .filter((entry) => !entry.internal)
    .map(networkOf)
    .filter((network): network is MailNetwork => network !== undefined);
  const networks: MailNetwork[] = [];
  for (const host of hosts) {
    if (host === "" || host.startsWith("/")) {
      continue;
    }
    const addresses = await resolveMailHost(host, {
      timeoutMs: options.timeoutMs,
      ...(options.lookup === undefined ? {} : { lookup: options.lookup }),
    });
    for (const address of addresses) {
      const parsed = parseMailAddress(address);
      if (parsed === undefined) {
        continue;
      }
      const own = normalized(parsed);
      networks.push({ ...own, prefix: own.family === 4 ? 32 : 128 });
      for (const network of interfaces) {
        if (
          network.family === own.family &&
          prefixMatches(own.bytes, network.bytes, network.prefix)
        ) {
          networks.push(network);
        }
      }
    }
  }
  return networks;
}

// ---------------------------------------------------------------------------------------------
// The connection itself
// ---------------------------------------------------------------------------------------------

/** The address rules a connection is held to. `undefined` means host-configured: none. */
export interface MailAddressRules {
  /** The installation's internal networks, derived afresh for each connection. */
  readonly internalNetworks: () => Promise<readonly MailNetwork[]>;
}

function sameAddress(left: string | undefined, right: string): boolean {
  if (left === undefined) {
    return false;
  }
  const a = parseMailAddress(left);
  const b = parseMailAddress(right);
  if (a === undefined || b === undefined) {
    return false;
  }
  const na = normalized(a);
  const nb = normalized(b);
  return na.family === nb.family && na.bytes.every((byte, index) => byte === nb.bytes[index]);
}

function connectOnce(
  address: string,
  port: number,
  timeoutMs: number,
  deadline: MailDeadline,
): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = new Socket();
    deadline.track(socket);
    const timer = setTimeout(() => {
      socket.destroy();
      reject(
        new MailTransportError("MAIL_PROVIDER_UNAVAILABLE", {
          connected: false,
        }),
      );
    }, timeoutMs);
    socket.once("error", () => {
      clearTimeout(timer);
      socket.destroy();
      reject(
        new MailTransportError("MAIL_PROVIDER_UNAVAILABLE", {
          connected: false,
        }),
      );
    });
    socket.connect({ family: isIP(address), host: address, port }, () => {
      clearTimeout(timer);
      // The kernel's own record of the peer, compared with the address that was checked: the socket
      // Nodemailer receives is connected to exactly that address, or to nothing.
      if (!sameAddress(socket.remoteAddress, address)) {
        socket.destroy();
        reject(
          new MailTransportError("MAIL_PROVIDER_UNAVAILABLE", {
            connected: false,
          }),
        );
        return;
      }
      socket.removeAllListeners("error");
      resolve(socket);
    });
  });
}

/**
 * Resolves `host`, checks every address it resolves to, and connects to the first checked address
 * that answers, trying the next only after a failed connect. Every address it may fall back to was
 * checked before the first was tried; if any is refused, the name is refused outright, because a
 * name that resolves to an internal address is either a mistake or an attempt to reach one.
 */
export async function openMailConnection(input: {
  readonly host: string;
  readonly port: number;
  readonly rules: MailAddressRules | undefined;
  readonly dnsTimeoutMs: number;
  readonly connectTimeoutMs: number;
  readonly deadline: MailDeadline;
  readonly lookup?: MailHostLookup;
}): Promise<Socket> {
  const addresses = await resolveMailHost(input.host, {
    timeoutMs: input.dnsTimeoutMs,
    ...(input.lookup === undefined ? {} : { lookup: input.lookup }),
  });
  if (input.rules !== undefined) {
    let internal: readonly MailNetwork[];
    try {
      internal = await input.rules.internalNetworks();
    } catch {
      throw new MailTransportError("MAIL_PROVIDER_UNAVAILABLE", {
        connected: false,
      });
    }
    for (const address of addresses) {
      const refusal = classifyMailAddress(address, internal);
      if (refusal !== undefined) {
        throw new MailTransportError("MAIL_PROVIDER_UNAVAILABLE", {
          connected: false,
          refusal,
        });
      }
    }
  }
  for (const address of addresses) {
    input.deadline.throwIfExpired();
    try {
      return await connectOnce(address, input.port, input.connectTimeoutMs, input.deadline);
    } catch (error) {
      if (input.deadline.expired) {
        throw error;
      }
    }
  }
  throw new MailTransportError("MAIL_PROVIDER_UNAVAILABLE", {
    connected: false,
  });
}

/**
 * One deadline over a whole send or probe. When it fires, every socket it tracks is destroyed, so no
 * byte can leave after it, whatever Nodemailer is still waiting on; its own late callbacks find a
 * closed socket and are ignored.
 */
export interface MailDeadline {
  readonly expired: boolean;
  /** Settles with a `MAIL_PROVIDER_UNAVAILABLE` rejection when the deadline fires. */
  readonly fired: Promise<never>;
  track(socket: Socket): void;
  throwIfExpired(): void;
  /** Stops the timer, and destroys every tracked socket that is still open. */
  dispose(): void;
}

export function createMailDeadline(timeoutMs: number, connected: () => boolean): MailDeadline {
  const sockets = new Set<Socket>();
  let expired = false;
  let timer: NodeJS.Timeout | undefined;
  const fired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      expired = true;
      for (const socket of sockets) {
        socket.destroy();
      }
      reject(
        new MailTransportError("MAIL_PROVIDER_UNAVAILABLE", {
          connected: connected(),
        }),
      );
    }, timeoutMs);
  });
  // Observed here so an unused deadline never becomes an unhandled rejection.
  fired.catch(() => undefined);
  return {
    get expired() {
      return expired;
    },
    fired,
    track(socket) {
      if (expired) {
        socket.destroy();
        return;
      }
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
    },
    throwIfExpired() {
      if (expired) {
        throw new MailTransportError("MAIL_PROVIDER_UNAVAILABLE", {
          connected: connected(),
        });
      }
    },
    dispose() {
      clearTimeout(timer);
      for (const socket of sockets) {
        socket.destroy();
      }
      sockets.clear();
    },
  };
}
