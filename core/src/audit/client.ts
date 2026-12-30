import { isIP } from "node:net";

/**
 * What a record may say about the client (ADR 0080 §2): its network, never its address, and a short
 * browser and platform family, never the user-agent header. These are the TypeScript twins of
 * `ekklesia_core_security_audit_client_network` and `ekklesia_core_security_audit_client_kind`
 * (`core/drizzle/0012_security_audit_capture.sql`, replaced for the kind by migration 0029), so a
 * boundary record and a table record describe the same client the same way; an integration test holds
 * them equal.
 *
 * Both keep a value they already made. A session's row stores only these two values (ADR 0081 §1), and
 * the capture trigger describes the client from that row.
 */

function ipv4Network(address: string): string {
  const octets = address.split(".").map(Number);
  return `${octets[0]}.${octets[1]}.${octets[2]}.0/24`;
}

function expandIpv6(address: string): number[] {
  // Eight 16-bit groups, from the canonical or compressed form, with an embedded IPv4 tail.
  let text = address;
  const embedded = /(\d+\.\d+\.\d+\.\d+)$/u.exec(text);
  if (embedded?.[1] !== undefined) {
    const octets = embedded[1].split(".").map(Number);
    text = `${text.slice(0, -embedded[1].length)}${(((octets[0] ?? 0) << 8) | (octets[1] ?? 0)).toString(16)}:${(((octets[2] ?? 0) << 8) | (octets[3] ?? 0)).toString(16)}`;
  }
  const [head, tail] = text.includes("::") ? text.split("::") : [text, undefined];
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const missing = 8 - left.length - right.length;
  const groups = [...left, ...Array(tail === undefined ? 0 : missing).fill("0"), ...right];
  return groups.map((group) => Number.parseInt(group || "0", 16));
}

function formatIpv6(groups: readonly number[]): string {
  // PostgreSQL's canonical text: the longest run of two or more zero groups becomes "::".
  let bestStart = -1;
  let bestLength = 0;
  for (let start = 0; start < 8; ) {
    if (groups[start] !== 0) {
      start += 1;
      continue;
    }
    let end = start;
    while (end < 8 && groups[end] === 0) {
      end += 1;
    }
    if (end - start > bestLength && end - start >= 2) {
      bestStart = start;
      bestLength = end - start;
    }
    start = end;
  }
  const hex = groups.map((group) => group.toString(16));
  if (bestStart < 0) {
    return hex.join(":");
  }
  const left = hex.slice(0, bestStart).join(":");
  const right = hex.slice(bestStart + bestLength).join(":");
  return `${left}::${right}`;
}

/** The address's IPv4 /24 or IPv6 /56 network, as PostgreSQL writes it; undefined if it is none. */
export function clientNetworkOf(address: string | null | undefined): string | undefined {
  // A network this function already made is described again by its own address.
  const trimmed = (address?.trim() ?? "").replace(/\/(?:24|56)$/u, "");
  const family = isIP(trimmed);
  if (family === 4) {
    return ipv4Network(trimmed);
  }
  // PostgreSQL's inet has no zone ids ("fe80::1%eth0"), so neither does this.
  if (family !== 6 || trimmed.includes("%")) {
    return undefined;
  }
  const groups = expandIpv6(trimmed.toLowerCase());
  // IPv4-mapped, in either spelling ("::ffff:192.0.2.1" or "::ffff:c000:201"), counts as IPv4.
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    const high = groups[6] ?? 0;
    const low = groups[7] ?? 0;
    return ipv4Network(`${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`);
  }
  const masked = groups.map((group, index) =>
    index < 3 ? group : index === 3 ? group & 0xff00 : 0,
  );
  return `${formatIpv6(masked)}/56`;
}

/** Exactly what {@link clientKindOf} can answer. */
const CLIENT_KIND =
  /^(?:Edge|Opera|Firefox|Chrome|Safari|Other browser) on (?:iOS|Android|ChromeOS|Windows|macOS|Linux|another platform)$/u;

/** "Firefox on Linux", from a user agent; undefined for none. */
export function clientKindOf(agent: string | null | undefined): string | undefined {
  if (agent === null || agent === undefined || agent.trim() === "") {
    return undefined;
  }
  if (CLIENT_KIND.test(agent)) {
    return agent;
  }
  const browser = /Edg(e|A|iOS)?\//u.test(agent)
    ? "Edge"
    : /(OPR|Opera)\//u.test(agent)
      ? "Opera"
      : /(Firefox|FxiOS)\//u.test(agent)
        ? "Firefox"
        : /(Chrome|CriOS|Chromium)\//u.test(agent)
          ? "Chrome"
          : /Safari\//u.test(agent)
            ? "Safari"
            : "Other browser";
  const platform = /(iPhone|iPad|iPod)/u.test(agent)
    ? "iOS"
    : /Android/u.test(agent)
      ? "Android"
      : /CrOS/u.test(agent)
        ? "ChromeOS"
        : /Windows/u.test(agent)
          ? "Windows"
          : /Mac OS X|Macintosh/u.test(agent)
            ? "macOS"
            : /Linux/u.test(agent)
              ? "Linux"
              : "another platform";
  return `${browser} on ${platform}`;
}
