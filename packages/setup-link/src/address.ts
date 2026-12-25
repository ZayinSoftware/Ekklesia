import { isPairingCode } from "./code.js";

/** The one UDP port a server listens on while it is being set up, unless its link names another. */
export const SETUP_PORT = 8443;

/** Where a server waits for its setup page. */
export interface SetupServer {
  /** An IPv4 or IPv6 address, never a name: setup asks no name server anything. */
  readonly address: string;
  readonly port: number;
}

/** What a setup link says: the server, and with a scanned QR code also its pairing code. */
export interface SetupLink extends SetupServer {
  readonly code?: string;
}

/** An IPv4 address's four numbers, or `undefined`. Plain decimal only: `010.0.0.1` is refused. */
function ipv4Parts(address: string): readonly [number, number, number, number] | undefined {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address);
  const parts = match?.slice(1).map(Number) ?? [];
  if (parts.length !== 4 || parts.some((part) => part > 255) || parts.join(".") !== address) {
    return undefined;
  }
  return parts as unknown as readonly [number, number, number, number];
}

/** An IPv6 address's eight groups, or `undefined`. No zone, and no embedded IPv4 address. */
function ipv6Groups(address: string): readonly number[] | undefined {
  if (!/^[0-9a-f:]{2,39}$/i.test(address)) {
    return undefined;
  }
  const halves = address.split("::");
  const groups = (half: string | undefined): string[] => (half ? half.split(":") : []);
  const [head, tail] = [groups(halves[0]), groups(halves[1])];
  const missing = 8 - head.length - tail.length;
  if (
    halves.length > 2 ||
    (halves.length === 2 ? missing < 1 : missing !== 0) ||
    [...head, ...tail].some((group) => !/^[0-9a-f]{1,4}$/i.test(group))
  ) {
    return undefined;
  }
  return [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail].map(
    (group) => Number.parseInt(group, 16),
  );
}

/** Whether a value is an address one server can have: not a name, "every address", or a group. */
export function isServerAddress(address: string): boolean {
  const four = ipv4Parts(address);
  if (four) {
    return four[0] !== 0 && four[0] < 224;
  }
  const six = ipv6Groups(address);
  return six !== undefined && six.some((group) => group !== 0) && (six[0] ?? 0) < 0xff00;
}

/**
 * Whether an address is on a church's own network, or a VPN into it: private, link-local, loopback,
 * or shared (100.64.0.0/10, which mesh VPNs use). Everything else can be anyone's server on the
 * internet, and the setup page says so before it sends one anything.
 */
export function isLocalServer(address: string): boolean {
  const four = ipv4Parts(address);
  if (four) {
    const [a, b] = four;
    return (
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  const six = ipv6Groups(address);
  if (!six) {
    return false;
  }
  const first = six[0] ?? 0;
  const loopback = six.slice(0, 7).every((group) => group === 0) && six[7] === 1;
  return loopback || (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80;
}

/** The fragment of a setup link, without its `#`: `192.168.1.20`, with a code `192.168.1.20/R3HNV6EC`. */
export function formatSetupLink(link: SetupLink): string {
  const host = link.address.includes(":") ? `[${link.address}]` : link.address;
  const port = link.port === SETUP_PORT ? "" : `:${link.port}`;
  return `${host}${port}${link.code === undefined ? "" : `/${link.code}`}`;
}

/**
 * Reads a setup link's fragment. It is untrusted text: anyone can write a link. A code that is not
 * exactly a code is dropped, and the page asks for it.
 */
export function readSetupLink(fragment: string): SetupLink | undefined {
  const match = /^#?(?:\[([0-9a-fA-F:]+)\]|([0-9.]+))(?::(\d{1,5}))?(?:\/([A-Za-z0-9-]*))?$/.exec(
    fragment,
  );
  const address = (match?.[1] ?? match?.[2] ?? "").toLowerCase();
  const port = match?.[3] === undefined ? SETUP_PORT : Number(match[3]);
  const bracketed = match?.[1] !== undefined;
  if (!isServerAddress(address) || bracketed !== address.includes(":")) {
    return undefined;
  }
  if (port < 1 || port > 65535) {
    return undefined;
  }
  const written = match?.[4]?.toUpperCase().replaceAll("-", "") ?? "";
  return isPairingCode(written) ? { address, code: written, port } : { address, port };
}

/** A server as a person reads it on both screens: its address, and its port when it is another one. */
export function describeSetupServer(server: SetupServer): string {
  return formatSetupLink({ address: server.address, port: server.port });
}
