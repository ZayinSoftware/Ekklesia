// The managed proxy's check of its publicly trusted certificates (ADR 0112 §2 and §6; slice S3b-2), run
// by deploy/ekklesia-install in a throwaway container from the installation's own image. For each of
// the installation's host names it reads one certificate and checks:
//   - its names: exactly that host name, nothing else;
//   - its chain: to the public roots of this image (Node's own), or to the test roots the checkout's
//     ACME endpoint names (deploy/acme-endpoint.conf, replaced only in the installer suite's staged test
//     source);
//   - its issuer: the one the endpoint names;
//   - its dates, against §6's thresholds, which are relative to the certificate's own lifetime so they
//     hold at 90, 64 and 45 days: a warning once less than a third of it remains, an error under 7
//     days, and expired. Under 45 days' lifetime the error comes at the same share of it, 7 in 45, so
//     a short-lived certificate (a CA's six-day profile, the installer suite's Pebble) is not an error
//     from the moment it is issued.
//
//   node acme-check.mjs <endpoint file> stored <directory> <host name>...
//       <directory>/<host name>.crt: the chain as the routing service stored it, the certificate first.
//       Before publish nothing serves it, so this is where it is read (§2).
//   node acme-check.mjs <endpoint file> served <address> <port> <host name>...
//       what the listener at <address>:<port> presents for that name (SNI), its chain verified by the
//       handshake itself (§2, "checked again through the listener").
//   node acme-check.mjs --site <CA file> <endpoint file> stored|served ...
//       CERTIFICATES=private-ca (§3a; slice S3b-4): the site certificate, judged against the site CA
//       alone. Its chain to that CA and no other root, its issuer that CA's subject, and its names
//       exactly the host names given, all of them, since one site certificate serves every host name.
//       While the site CA rotates (§8; slice S3b-4b), the file is its trust bundle, the old CA and the
//       new, and either is that CA; never more than those two.
//
// An address-only trial (ADR 0125) is reached by an IPv4 address, and object storage by that address
// and a port of its own. Its "host names" are `<address>` and `<address>:<port>`: a certificate names the
// address as an IP subject alternative name, served sends no SNI for it (RFC 6066 has none for an
// address), and `<address>:<port>` is checked on that port instead of <port>.
//
// One line per host name: `<state> <host name> <not before> <not after>`, the state valid, warning,
// error or expired, or `failed <host name> <reason>`, the reason a fixed word (missing, unreadable,
// names, chain, issuer, not-yet-valid, refused, timeout, handshake). Nothing printed carries a
// certificate's contents, a path or an address beyond the ones given. Exit 0 when every certificate is
// valid or only warned of, 1 otherwise, 2 on a usage error.
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { connect, rootCertificates } from "node:tls";

const DAY_MS = 24 * 60 * 60 * 1000;
export const ERROR_WITHIN_MS = 7 * DAY_MS;
// The shortest lifetime §6 names; below it the error threshold shrinks with the lifetime.
const ERROR_LIFETIME_MS = 45 * DAY_MS;
const TIMEOUT_MS = 10_000;
const HOST_NAME = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/u;
const ADDRESS_HOST = /^(\d{1,3}(?:\.\d{1,3}){3})(?::([1-9]\d{0,4}))?$/u;
const ENDPOINT_KEYS = new Set([
  "directory",
  "issuer",
  "directory-roots",
  "public-roots",
  "renew-interval",
  "dns-resolvers",
]);

/**
 * The endpoint file's `key=value` lines (comments and blank lines skipped). An unknown key, or one
 * given twice, makes the file invalid: nothing here guesses.
 */
export function parseEndpoint(text) {
  const values = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const at = line.indexOf("=");
    if (at <= 0) return null;
    const key = line.slice(0, at);
    if (!ENDPOINT_KEYS.has(key) || key in values) return null;
    values[key] = line.slice(at + 1);
  }
  if (!/^https:\/\/[^\s/]+\/\S*$/u.test(values.directory ?? "")) return null;
  if (!/^(C|O|CN)=\S.*$/u.test(values.issuer ?? "")) return null;
  return values;
}

/** Whether the certificate's issuer has the endpoint's `<attribute>=<value>`, or its prefix with `*`. */
export function issuerMatches(issuer, wanted) {
  const prefix = wanted.endsWith("*");
  const expected = prefix ? wanted.slice(0, -1) : wanted;
  return issuer
    .split("\n")
    .some((part) => (prefix ? part.startsWith(expected) : part === expected));
}

/** Every certificate in a PEM text, in order; null when one cannot be read. */
export function certificates(pem) {
  const blocks = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/gu) ?? [];
  try {
    return blocks.map((block) => new X509Certificate(block));
  } catch {
    return null;
  }
}

/**
 * Whether `leaf` chains, through the intermediates given, to one of the roots: each step issued and
 * signed by the next, every intermediate a CA, and every certificate on the way inside its own dates.
 */
export function chainsTo(leaf, intermediates, roots, now) {
  const inDates = (certificate) =>
    Date.parse(certificate.validFrom) <= now && now < Date.parse(certificate.validTo);
  const issuedBy = (child, parent) => child.checkIssued(parent) && child.verify(parent.publicKey);
  let current = leaf;
  for (let depth = 0; depth <= intermediates.length; depth += 1) {
    if (roots.some((root) => issuedBy(current, root) && inDates(root))) return true;
    const next = intermediates.find(
      (candidate) => candidate !== current && candidate.ca && issuedBy(current, candidate),
    );
    if (next === undefined || !inDates(next)) return false;
    current = next;
  }
  return false;
}

/** How long before its end a certificate of this lifetime is an error: 7 days at every lifetime §6
 * names (90, 64 and 45 days) and above, and 7/45 of a shorter one. */
export function errorWithin(lifetime) {
  return Math.min(ERROR_WITHIN_MS, (lifetime * ERROR_WITHIN_MS) / ERROR_LIFETIME_MS);
}

/** The state of a certificate's dates now, by §6's thresholds. */
export function datesState(notBefore, notAfter, now) {
  if (now < notBefore) return "not-yet-valid";
  const remaining = notAfter - now;
  if (remaining <= 0) return "expired";
  if (remaining < errorWithin(notAfter - notBefore)) return "error";
  if (remaining * 3 < notAfter - notBefore) return "warning";
  return "valid";
}

/**
 * The IPv4 address an address-only trial's host name stands for, and the port it names, if any (ADR
 * 0125); null for a host name, or for anything that is neither.
 */
export function addressHost(name) {
  const match = ADDRESS_HOST.exec(name);
  if (match === null || !net.isIPv4(match[1])) return null;
  const port = match[2] === undefined ? undefined : Number(match[2]);
  if (port !== undefined && port > 65535) return null;
  return { address: match[1], port };
}

/** Whether a name given on the command line is a host name, or an address-only trial's. */
export function hostValid(name) {
  return HOST_NAME.test(name) || addressHost(name) !== null;
}

/** A host name as a certificate's subject alternative name reads: `DNS:<name>`, or, for an address
 * (with or without its port, which no certificate names), `IP Address:<address>`. */
function alternativeName(host) {
  const literal = addressHost(host);
  return literal === null ? `DNS:${host}` : `IP Address:${literal.address}`;
}

/** Whether a certificate's names are exactly the expected host names, each once, nothing else: the
 * complete set, compared both ways, and no name repeated (a repeat must not stand in for one missing).
 * An address and the same address with a port are one name. */
export function namesAre(leaf, hosts) {
  const names = (leaf.subjectAltName ?? "").split(", ").filter((name) => name !== "");
  const given = new Set(names);
  const wanted = new Set(hosts.map(alternativeName));
  return (
    given.size === names.length &&
    given.size === wanted.size &&
    [...wanted].every((name) => given.has(name)) &&
    [...given].every((name) => wanted.has(name))
  );
}

/**
 * Judges one certificate for one host name: names, issuer and dates; its chain is judged by the caller
 * (`chained`), offline from storage or by the handshake. Returns the line to print. With `site` (the
 * site CA's certificates, one or, while it rotates, the old and the new, and every host name;
 * private-ca), the names must be all of them, and the issuer one of those CAs' subjects.
 */
export function judge(host, leaf, chained, issuer, now, site) {
  if (site === undefined) {
    if (!namesAre(leaf, [host])) return `failed ${host} names`;
    if (!issuerMatches(leaf.issuer, issuer)) return `failed ${host} issuer`;
  } else {
    if (!namesAre(leaf, site.hosts)) return `failed ${host} names`;
    if (!site.authorities.some((authority) => leaf.issuer === authority.subject))
      return `failed ${host} issuer`;
  }
  const notBefore = Date.parse(leaf.validFrom);
  const notAfter = Date.parse(leaf.validTo);
  const state = datesState(notBefore, notAfter, now);
  if (state === "not-yet-valid") return `failed ${host} not-yet-valid`;
  // An expired certificate fails its chain's own date check: it is reported as expired, not as a chain
  // that does not verify, and is served as it is until a renewal succeeds (§6).
  if (!chained && state !== "expired") return `failed ${host} chain`;
  const iso = (time) => new Date(time).toISOString().replace(/\.\d{3}Z$/u, "Z");
  return `${state} ${host} ${iso(notBefore)} ${iso(notAfter)}`;
}

function stored(endpoint, roots, directory, host, now, site) {
  let pem;
  try {
    pem = readFileSync(path.join(directory, `${host}.crt`), "utf8");
  } catch (error) {
    return `failed ${host} ${error?.code === "ENOENT" ? "missing" : "unreadable"}`;
  }
  const chain = certificates(pem);
  if (chain === null || chain.length === 0) return `failed ${host} unreadable`;
  const [leaf, ...intermediates] = chain;
  const rootCertificatesRead = certificates(roots.join("\n")) ?? [];
  return judge(
    host,
    leaf,
    chainsTo(leaf, intermediates, rootCertificatesRead, now),
    endpoint.issuer,
    now,
    site,
  );
}

function served(endpoint, testRoots, address, port, host, site) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (line) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(line);
    };
    // Verified by the handshake, never turned off: an unauthorized peer is reported, never trusted.
    // rejectUnauthorized is false only so an expired certificate is reported as expired. An address
    // is sent no SNI, and one with a port is checked on that port (ADR 0125).
    const literal = addressHost(host);
    const socket = connect({
      host: address,
      port: literal?.port ?? port,
      ...(literal === null ? { servername: host } : {}),
      ...(testRoots === undefined ? {} : { ca: testRoots }),
      rejectUnauthorized: false,
      ALPNProtocols: ["http/1.1"],
    });
    const timer = setTimeout(() => finish(`failed ${host} timeout`), TIMEOUT_MS);
    socket.once("secureConnect", () => {
      const peer = socket.getPeerCertificate(false);
      if (!peer?.raw) return finish(`failed ${host} handshake`);
      let leaf;
      try {
        leaf = new X509Certificate(peer.raw);
      } catch {
        return finish(`failed ${host} unreadable`);
      }
      finish(judge(host, leaf, socket.authorized, endpoint.issuer, Date.now(), site));
    });
    socket.once("error", (error) =>
      finish(
        `failed ${host} ${error?.code === "ECONNREFUSED" || error?.code === "ECONNRESET" ? "refused" : "handshake"}`,
      ),
    );
  });
}

async function main(argv) {
  let siteFile;
  let args = argv;
  if (args[0] === "--site") {
    siteFile = args[1];
    args = args.slice(2);
  }
  const [endpointFile, mode, ...rest] = args;
  let endpoint = null;
  try {
    endpoint = parseEndpoint(readFileSync(endpointFile, "utf8"));
  } catch {
    endpoint = null;
  }
  if (endpoint === null) {
    console.log("failed the ACME endpoint file could not be read");
    return 2;
  }
  let testRoots;
  if (endpoint["public-roots"] !== undefined) {
    try {
      testRoots = readFileSync(
        path.resolve(path.dirname(endpointFile), "..", endpoint["public-roots"]),
        "utf8",
      );
    } catch {
      console.log("failed the ACME endpoint's test roots could not be read");
      return 2;
    }
  }
  let roots = testRoots === undefined ? [...rootCertificates] : [testRoots];
  // private-ca: the site CA is the one root, for storage and the handshake alike; never a public one.
  // While it rotates, its trust bundle: the old CA and the new, both roots, and no third.
  let site;
  if (siteFile !== undefined) {
    let pem;
    try {
      pem = readFileSync(siteFile, "utf8");
    } catch {
      pem = "";
    }
    const read = certificates(pem);
    if (
      read === null ||
      read.length === 0 ||
      read.length > 2 ||
      !read.every((certificate) => certificate.ca)
    ) {
      console.log("failed the site CA's certificate could not be read");
      return 2;
    }
    roots = [pem];
    testRoots = pem;
    site = { authorities: read, hosts: [] };
  }
  let lines;
  if (mode === "stored" && rest.length >= 2 && rest.slice(1).every(hostValid)) {
    const [directory, ...hosts] = rest;
    const now = Date.now();
    if (site !== undefined) site.hosts = hosts;
    lines = hosts.map((host) => stored(endpoint, roots, directory, host, now, site));
  } else if (
    mode === "served" &&
    rest.length >= 3 &&
    net.isIPv4(rest[0]) &&
    /^[1-9]\d{0,4}$/u.test(rest[1]) &&
    rest.slice(2).every(hostValid)
  ) {
    const [address, port, ...hosts] = rest;
    if (site !== undefined) site.hosts = hosts;
    lines = [];
    for (const host of hosts)
      lines.push(await served(endpoint, testRoots, address, Number(port), host, site));
  } else {
    console.log(
      "failed usage: acme-check.mjs [--site <CA file>] <endpoint file> stored <directory> <host name>... | served <address> <port> <host name>...",
    );
    return 2;
  }
  for (const line of lines) console.log(line);
  return lines.every((line) => line.startsWith("valid ") || line.startsWith("warning ")) ? 0 : 1;
}

if (process.argv[1]?.endsWith("acme-check.mjs")) {
  process.exit(await main(process.argv.slice(2)));
}
