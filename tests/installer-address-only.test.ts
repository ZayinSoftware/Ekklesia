import { execFile } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { type ConnectionOptions, connect, createServer, type TLSSocket } from "node:tls";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { addressHost, hostValid, namesAre } from "../deploy/scripts/acme-check.mjs";

/**
 * Address-only trial installations (ADR 0125), with Docker stubbed: ADDRESS_ONLY=yes and what it
 * chooses and refuses; the address standing where host names stand; the site CA locked to that one
 * address and the site certificate naming it, as OpenSSL and Node verify them; acme-check.mjs and
 * tls-check.mjs checking an address; the routing service publishing object storage's port, its storage
 * site passing no cookie and serving nothing that runs; and the trial marked as one. The whole path,
 * with the routing service serving it, is proved by scripts/test-installer.sh.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const installerFile = path.join(repositoryRoot, "deploy", "ekklesia-install");
const checkScript = path.join(repositoryRoot, "deploy", "scripts", "acme-check.mjs");
const tlsCheckScript = path.join(repositoryRoot, "deploy", "scripts", "tls-check.mjs");
const execFileAsync = promisify(execFile);
const scratch: string[] = [];

afterAll(async () => {
  await Promise.all(scratch.map((directory) => rm(directory, { recursive: true, force: true })));
});

async function temporary(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-address-only-"));
  scratch.push(directory);
  return directory;
}

const INSTALLATION = "0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const ADDRESS = "192.168.1.10";

/** Runs a script with the installer's functions loaded (its final `main "$@"` dropped), in $WORK. */
async function withInstaller(
  script: string,
  work?: string,
): Promise<{ code: number; output: string; work: string }> {
  const directory = work ?? (await temporary());
  const functions = path.join(directory, "installer.sh");
  const lines = (await readFile(installerFile, "utf8")).split("\n");
  while (lines.at(-1) === "") lines.pop();
  expect(lines.at(-1)).toBe('main "$@"');
  await writeFile(functions, `${lines.slice(0, -1).join("\n")}\n`);
  try {
    const { stdout, stderr } = await execFileAsync(
      "bash",
      [
        "-c",
        `source ${JSON.stringify(functions)}\nexec {operator_input}</dev/null\nWORK=${JSON.stringify(directory)}\n${script}`,
      ],
      { env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } },
    );
    return { code: 0, output: stdout + stderr, work: directory };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return {
      code: failure.code ?? 1,
      output: (failure.stdout ?? "") + (failure.stderr ?? ""),
      work: directory,
    };
  }
}

const HOST = [
  "eth0 192.168.1.10/24 192.168.1.255",
  "lo 127.0.0.1/8 -",
  "eth2 198.51.100.5/24 198.51.100.255",
].join("\\n");

const stubs = [
  `docker_security() { printf 'rootless=no userns=no\\n'; }`,
  `host_ipv4_addresses() { printf '%b\\n' ${JSON.stringify(HOST)}; }`,
  `docker_ipv4_networks() { printf '172.17.0.0/16 172.17.0.1\\n'; }`,
  "ss() { :; }",
  "require_local_docker() { :; }",
  "compose_args=()",
  // Nothing here may reach Docker: a call is a failure the tests see.
  'docker() { printf "docker called: %s\\n" "$*" >&2; return 1; }',
].join("\n");

/** A trial's `network` file, as its first install run records it. */
const recordedFor = (address: string, port = 8443) =>
  [
    "proxy=caddy",
    "origins=same",
    "dashboard-hostname=",
    "private=yes",
    `hostnames=${address} ${address}:${port}`,
    "ingress-subnet=10.249.221.0/24",
    "certificates=private-ca",
    `listen-address=${address}`,
    "public-subnet=10.249.222.0/24",
    "address-only=yes",
    `storage-port=${port}`,
  ].join("\\n");
const RECORDED = recordedFor(ADDRESS);

/** The answers a trial's install run resolves (resolve_address_answers), for its configurations. */
const trialAnswers = (address = ADDRESS, port = 8443) =>
  `answers[ADDRESS_ONLY]=yes; answers[PROXY]=caddy; answers[ORIGINS]=same; answers[PRIVATE]=yes; answers[CERTIFICATES]=private-ca; answers[LISTEN_ADDRESS]=${address}; answers[STORAGE_PORT]=${port}; answers[HOSTNAME]=${address}; answers[STORAGE_HOSTNAME]=${address}:${port}`;

const base = (recorded = "") =>
  [
    `checkout=${JSON.stringify(repositoryRoot)}; scripts_directory="$checkout/deploy/scripts"`,
    `instance=main; project=ekklesia-main; install_id=${INSTALLATION}; source_revision=rev`,
    'etc_root="$WORK/etc"; state_root="$WORK/state"; etc_directory="$etc_root/main"; state_directory="$state_root/main"',
    'mkdir -p "$etc_directory" "$state_directory/steps" "$state_directory/logs"',
    // Unprivileged, as CI runs it: ownership is the host's, never what these tests prove.
    "chown() { :; }",
    'ensure_directory() { mkdir -p -- "$3"; chmod "$1" -- "$3"; }',
    recorded ? `printf '%b\\n' ${JSON.stringify(recorded)} >"$etc_directory/network"` : "",
  ].join("\n");

/** The answers an install run resolves, before anything is made: its own, then networking's. */
const resolved = (given: string, recorded = "") =>
  withInstaller(
    [
      base(recorded),
      stubs,
      given,
      "resolve_install_answers && resolve_network_answers && echo resolved",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a bash expansion, not a template
      'for key in ADDRESS_ONLY PROXY CERTIFICATES PRIVATE ORIGINS LISTEN_ADDRESS STORAGE_PORT HOSTNAME STORAGE_HOSTNAME; do printf "%s=%s\\n" "$key" "${answers[$key]-}"; done',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: a bash expansion, not a template
      'printf "given=%s\\n" "$(printf "%s\\n" "${!given_answers[@]}" | sort | paste -sd, -)"',
      'printf "hostnames=%s\\n" "$(installation_hostnames | paste -sd" " -)"',
    ].join("\n"),
  );

/** As the tls step makes them for private-ca: the site CA, then the site certificate. */
const made = "ensure_site_authority >/dev/null\nrenew_due_certificates >/dev/null";

async function openssl(...args: string[]): Promise<string> {
  return (await execFileAsync("openssl", args)).stdout;
}

/** A certificate the CA in <ca directory> signs for <alternative name>, as <directory>/<name>.crt. */
async function signed(
  caDirectory: string,
  directory: string,
  name: string,
  alternativeName: string,
): Promise<string> {
  const file = (suffix: string) => path.join(directory, `${name}.${suffix}`);
  await writeFile(
    file("cnf"),
    `subjectAltName = ${alternativeName}\nbasicConstraints = CA:FALSE\nextendedKeyUsage = serverAuth\n`,
  );
  await openssl(
    "req",
    "-new",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:P-256",
    "-nodes",
    "-keyout",
    file("key"),
    "-out",
    file("csr"),
    "-subj",
    `/CN=${name}`,
  );
  await openssl(
    "x509",
    "-req",
    "-in",
    file("csr"),
    "-CA",
    path.join(caDirectory, "ca.crt"),
    "-CAkey",
    path.join(caDirectory, "ca.key"),
    "-CAcreateserial",
    "-days",
    "30",
    "-extfile",
    file("cnf"),
    "-out",
    file("crt"),
  );
  return file("crt");
}

async function verify(caFile: string, certificate: string): Promise<string> {
  const verified = await execFileAsync("openssl", ["verify", "-CAfile", caFile, certificate]).catch(
    (error: { stdout?: string; stderr?: string }) => error,
  );
  return `${verified.stdout ?? ""}${verified.stderr ?? ""}`;
}

/** A TLS server on <address>, a random port, presenting <certificate>; it records each SNI it is sent. */
async function serve(address: string, certificate: string, key: string) {
  const names: string[] = [];
  const server = createServer({
    cert: await readFile(certificate),
    key: await readFile(key),
    SNICallback: (name, callback) => {
      names.push(name);
      callback(null, undefined);
    },
  });
  server.on("secureConnection", (socket: TLSSocket) => socket.end());
  await new Promise<void>((resolve) => server.listen(0, address, resolve));
  return { server, port: (server.address() as { port: number }).port, names };
}

function handshake(options: ConnectionOptions): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(options);
    socket.once("secureConnect", () => {
      socket.destroy();
      resolve("connected");
    });
    socket.once("error", (failure: Error) => resolve(failure.message));
  });
}

// --- The answers (§1, §2) --------------------------------------------------------------------------------

describe("ADDRESS_ONLY=yes", () => {
  it("chooses the managed proxy, the site CA, private mode and one origin, and puts the address where host names stand", async () => {
    const result = await resolved(
      `answers[ADDRESS_ONLY]=yes; answers[LISTEN_ADDRESS]=${ADDRESS}; given_answers[ADDRESS_ONLY]=1; given_answers[LISTEN_ADDRESS]=1`,
    );
    expect(result.output).toContain("resolved");
    expect(result.output).toContain(
      [
        "ADDRESS_ONLY=yes",
        "PROXY=caddy",
        "CERTIFICATES=private-ca",
        "PRIVATE=yes",
        "ORIGINS=same",
        `LISTEN_ADDRESS=${ADDRESS}`,
        "STORAGE_PORT=8443",
        `HOSTNAME=${ADDRESS}`,
        `STORAGE_HOSTNAME=${ADDRESS}:8443`,
      ].join("\n"),
    );
    // The installer's own values are never kept as answers the operator gave.
    expect(result.output).toContain("given=ADDRESS_ONLY,LISTEN_ADDRESS\n");
    expect(result.output).toContain(`hostnames=${ADDRESS} ${ADDRESS}:8443\n`);
  });

  it("takes another storage port, and repeats of what it chooses", async () => {
    const result = await resolved(
      `answers[ADDRESS_ONLY]=yes; answers[LISTEN_ADDRESS]=${ADDRESS}; answers[STORAGE_PORT]=9443; answers[PROXY]=caddy; answers[CERTIFICATES]=private-ca; answers[PRIVATE]=yes; answers[ORIGINS]=same`,
    );
    expect(result.output).toContain("resolved");
    expect(result.output).toContain(`STORAGE_HOSTNAME=${ADDRESS}:9443\n`);
  });

  it.each([
    ["PROXY=tunnel", "answers[PROXY]=tunnel", "ADDRESS_ONLY=yes means PROXY=caddy (ADR 0125 §1)"],
    [
      "CERTIFICATES=dns-01",
      "answers[CERTIFICATES]=dns-01",
      "ADDRESS_ONLY=yes means CERTIFICATES=private-ca (ADR 0125 §1)",
    ],
    ["PRIVATE=no", "answers[PRIVATE]=no", "ADDRESS_ONLY=yes means PRIVATE=yes (ADR 0125 §1)"],
    [
      "ORIGINS=split",
      "answers[ORIGINS]=split",
      "ADDRESS_ONLY=yes means ORIGINS=same (ADR 0125 §1)",
    ],
    [
      "HOSTNAME",
      "answers[HOSTNAME]=ekklesia.example.org",
      "HOSTNAME is refused with ADDRESS_ONLY=yes",
    ],
    [
      "STORAGE_HOSTNAME",
      "answers[STORAGE_HOSTNAME]=storage.example.org",
      "STORAGE_HOSTNAME is refused with ADDRESS_ONLY=yes",
    ],
    [
      "DASHBOARD_HOSTNAME",
      "answers[DASHBOARD_HOSTNAME]=dashboard.example.org",
      "DASHBOARD_HOSTNAME is refused with ADDRESS_ONLY=yes",
    ],
    [
      "PUBLIC_HOSTNAMES",
      `answers[PUBLIC_HOSTNAMES]=${ADDRESS}`,
      "PUBLIC_HOSTNAMES is refused with ADDRESS_ONLY=yes",
    ],
    ["TUNNEL", "answers[TUNNEL]=existing", "TUNNEL is only for PROXY=tunnel."],
    [
      "PROXY_LISTEN",
      `answers[PROXY_LISTEN]=${ADDRESS}:9443`,
      "PROXY_LISTEN is only for PROXY=other",
    ],
    [
      "DNS_PROVIDER",
      "answers[DNS_PROVIDER]=cloudflare",
      "DNS_PROVIDER is only for CERTIFICATES=dns-01",
    ],
    ["port 80", "answers[STORAGE_PORT]=80", "STORAGE_PORT must be a TCP port from 1024 to 65535"],
    [
      "port 1023",
      "answers[STORAGE_PORT]=1023",
      "STORAGE_PORT must be a TCP port from 1024 to 65535",
    ],
    ["port 2020", "answers[STORAGE_PORT]=2020", "other than 2020"],
    [
      "port 65536",
      "answers[STORAGE_PORT]=65536",
      "STORAGE_PORT must be a TCP port from 1024 to 65535",
    ],
    [
      "a public address",
      "answers[LISTEN_ADDRESS]=198.51.100.5",
      "PRIVATE=yes, but LISTEN_ADDRESS, 198.51.100.5, is a public address",
    ],
  ])("refuses %s before anything is made", async (_name, given, message) => {
    const result = await resolved(
      `answers[ADDRESS_ONLY]=yes; answers[LISTEN_ADDRESS]=${ADDRESS}; ${given}`,
    );
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(message);
    expect(result.output).not.toContain("resolved");
    expect(result.output).not.toContain("docker called");
  });

  it("needs LISTEN_ADDRESS, and refuses STORAGE_PORT without it, and an address as a host name", async () => {
    const without = await resolved("answers[ADDRESS_ONLY]=yes");
    expect(without.code).not.toBe(0);
    expect(without.output).toContain("LISTEN_ADDRESS is required");
    const port = await resolved(
      "answers[HOSTNAME]=ekklesia.example.org; answers[STORAGE_HOSTNAME]=storage.example.org; answers[STORAGE_PORT]=8443",
    );
    expect(port.code).not.toBe(0);
    expect(port.output).toContain("STORAGE_PORT is only for ADDRESS_ONLY=yes (ADR 0125 §1).");
    for (const key of ["HOSTNAME", "STORAGE_HOSTNAME"]) {
      const address = await resolved(
        `answers[HOSTNAME]=ekklesia.example.org; answers[STORAGE_HOSTNAME]=storage.example.org; answers[${key}]=${ADDRESS}`,
      );
      expect(address.code).not.toBe(0);
      expect(address.output).toContain(
        `${key} must be a host name, not an address. To reach the installation by this server's address alone, as a trial, give ADDRESS_ONLY=yes and LISTEN_ADDRESS instead of host names (ADR 0125).`,
      );
    }
    // A name whose last label is all digits is never a host name (RFC 3696 §2).
    const numeric = await withInstaller('valid_hostname "ekklesia.10" || echo refused');
    expect(numeric.output).toContain("refused");
  });

  it("is recorded with its storage port, and never changed by a later run", async () => {
    const recorded = await withInstaller(
      [
        base(),
        stubs,
        `answers[ADDRESS_ONLY]=yes; answers[LISTEN_ADDRESS]=${ADDRESS}`,
        "resolve_install_answers && resolve_network_answers",
        "write_if_changed() { printf '%s\\n' \"$4\"; }",
        "write_network 10.249.221.0/24 '' '' 10.249.222.0/24",
      ].join("\n"),
    );
    expect(recorded.output).toContain(
      `hostnames=${ADDRESS} ${ADDRESS}:8443\ningress-subnet=10.249.221.0/24\ncertificates=private-ca\nlisten-address=${ADDRESS}\npublic-subnet=10.249.222.0/24\naddress-only=yes\nstorage-port=8443\n`,
    );
    // A later run without it is one, as recorded.
    const later = await resolved("", RECORDED);
    expect(later.output).toContain("resolved");
    expect(later.output).toContain(`ADDRESS_ONLY=yes\n`);
    expect(later.output).toContain(`STORAGE_HOSTNAME=${ADDRESS}:8443\n`);
    for (const [given, message] of [
      [
        "answers[ADDRESS_ONLY]=no",
        "ADDRESS_ONLY differs from what instance main was installed with (yes)",
      ],
      [
        "answers[STORAGE_PORT]=9443",
        "STORAGE_PORT differs from what instance main was installed with (8443)",
      ],
      [
        "answers[LISTEN_ADDRESS]=192.168.1.11",
        "LISTEN_ADDRESS differs from what instance main was installed with (192.168.1.10)",
      ],
    ]) {
      const changed = await resolved(given ?? "", RECORDED);
      expect(changed.code).not.toBe(0);
      expect(changed.output).toContain(message);
    }
    // An installation recorded with host names never becomes one, and is not asked.
    const named = RECORDED.replace(
      `hostnames=${ADDRESS} ${ADDRESS}:8443`,
      "hostnames=ekklesia.example.org storage.example.org",
    )
      .replace("\\naddress-only=yes", "")
      .replace("\\nstorage-port=8443", "");
    const refused = await resolved(
      `answers[ADDRESS_ONLY]=yes; answers[LISTEN_ADDRESS]=${ADDRESS}`,
      named,
    );
    expect(refused.code).not.toBe(0);
    expect(refused.output).toContain(
      "ADDRESS_ONLY differs from what instance main was installed with (no)",
    );
    const plain = await withInstaller(
      [
        base(named),
        stubs,
        // biome-ignore lint/suspicious/noTemplateCurlyInString: a bash expansion, not a template
        'resolve_address_only && echo "ADDRESS_ONLY=${answers[ADDRESS_ONLY]}"',
      ].join("\n"),
    );
    expect(plain.output).toContain("ADDRESS_ONLY=no");
  });

  it("refuses ports another installation's listener holds on the address, and anything listening on any of the three", async () => {
    const other = await withInstaller(
      [
        base(),
        stubs,
        'mkdir -p "$etc_root/other"; touch "$etc_root/other/$MARKER_NAME"',
        `printf 'proxy=other\\nproxy-listen=${ADDRESS}:8443\\n' >"$etc_root/other/network"`,
        `answers[ADDRESS_ONLY]=yes; answers[LISTEN_ADDRESS]=${ADDRESS}; answers[STORAGE_PORT]=8443; answers[PROXY]=caddy`,
        "refuse_used_listen_address && echo free",
      ].join("\n"),
    );
    expect(other.code).not.toBe(0);
    expect(other.output).toContain(`${ADDRESS} already serves ports 80 and 443 for other`);
    // The same listener does not hold a port of an installation reached by host names.
    const named = await withInstaller(
      [
        base(),
        stubs,
        'mkdir -p "$etc_root/other"; touch "$etc_root/other/$MARKER_NAME"',
        `printf 'proxy=other\\nproxy-listen=${ADDRESS}:8443\\n' >"$etc_root/other/network"`,
        `answers[ADDRESS_ONLY]=no; answers[LISTEN_ADDRESS]=${ADDRESS}; answers[PROXY]=caddy`,
        "refuse_used_listen_address && echo free",
      ].join("\n"),
    );
    expect(named.output).toContain("free");
    const taken = await withInstaller(
      [
        base(),
        stubs,
        `ss() { printf 'LISTEN 0 4096 ${ADDRESS}:8443 0.0.0.0:*\\n'; }`,
        `answers[ADDRESS_ONLY]=yes; answers[LISTEN_ADDRESS]=${ADDRESS}; answers[STORAGE_PORT]=8443`,
        "refuse_taken_listen_address && echo free",
      ].join("\n"),
    );
    expect(taken.code).not.toBe(0);
    expect(taken.output).toContain(
      `something on this host already listens on ${ADDRESS}:8443, which LISTEN_ADDRESS (${ADDRESS}) needs for ports 80, 443 and 8443`,
    );
  });

  it("is never a restore's, and a trial's run is never restored onto another installation (§6)", async () => {
    const answered = await withInstaller(
      [base(), stubs, "answers[ADDRESS_ONLY]=yes", "restore_host_answers"].join("\n"),
    );
    expect(answered.code).not.toBe(0);
    expect(answered.output).toContain(
      "a restore is never reached by its address alone (ADDRESS_ONLY=yes): a trial is installed again, never restored onto another installation (ADR 0125 §6). Nothing was read.",
    );
    const staged = await withInstaller(
      [
        base(),
        stubs,
        'staged="$WORK/staged"; mkdir -p "$staged"',
        "restore_staged_etc() { printf '%s' \"$staged\"; }",
        "declare -A restore_chosen=([run]=2026-12-19T10:00:00Z)",
        `printf 'kind=development\\nrevision=${"a".repeat(40)}\\n' >"$staged/composition"`,
        ': >"$staged/modules"',
        `printf '%b\\n' ${JSON.stringify(RECORDED)} >"$staged/network"`,
        "restore_host_names() { echo HOST-NAMES-CHECKED; }",
        "restore_prepare",
      ].join("\n"),
    );
    expect(staged.code).not.toBe(0);
    expect(staged.output).toContain(
      "run 2026-12-19T10:00:00Z is a trial installation's, reached by its address alone: a trial is not moved or restored onto another installation (ADR 0125 §6).",
    );
    expect(staged.output).not.toContain("HOST-NAMES-CHECKED");
  });
});

// --- The site CA and the site certificate (§3) -----------------------------------------------------------

describe("the site CA of an address-only trial", () => {
  it("permits its one address and no host name, critically, and signs the site certificate for that address alone", async () => {
    const result = await withInstaller([base(RECORDED), stubs, made, "echo made"].join("\n"));
    expect(result.output).toContain("made");
    const routing = path.join(result.work, "etc", "main", "routing");
    const text = await openssl(
      "x509",
      "-noout",
      "-text",
      "-in",
      path.join(routing, "site-ca", "ca.crt"),
    );
    expect(text).toMatch(
      /X509v3 Name Constraints: critical\n\s+Permitted:\n\s+DNS:invalid\n\s+IP:192\.168\.1\.10\/255\.255\.255\.255\n\s+Signature Algorithm/u,
    );
    expect(text).not.toContain("Excluded");
    expect(text).toMatch(/Subject: CN ?= ?Site CA for 192\.168\.1\.10\n/u);
    const site = new X509Certificate(await readFile(path.join(routing, "site", "site.crt")));
    // One name: the address. The storage port is no part of a certificate's name.
    expect(site.subjectAltName).toBe(`IP Address:${ADDRESS}`);
    // Never the dotted address, which OpenSSL would read as a host name the CA does not permit.
    expect(site.subject).toBe("CN=Site certificate");
    expect(
      await verify(path.join(routing, "site-ca", "ca.crt"), path.join(routing, "site", "site.crt")),
    ).toContain(": OK");
    const days = (Date.parse(site.validTo) - Date.parse(site.validFrom)) / 86_400_000;
    expect(days).toBeLessThanOrEqual(397);
    // §8's check reads it as the certificate for exactly the installation's names.
    const check = await withInstaller(
      [
        base(RECORDED),
        stubs,
        `sh "$scripts_directory/server-certificate.sh" check "$etc_directory/routing/site-ca" "$etc_directory/routing/site" site ${ADDRESS} ${ADDRESS}:8443`,
        `sh "$scripts_directory/server-certificate.sh" check "$etc_directory/routing/site-ca" "$etc_directory/routing/site" site 192.168.1.11`,
      ].join("\n"),
      result.work,
    );
    expect(check.output).toMatch(/^valid ok \S+ \S+\ndue names /u);
    expect(result.output).not.toContain("docker called");
  });

  it("refuses, as OpenSSL and Node verify, a certificate it signs for another address or any host name", async () => {
    // Made for 127.0.0.1, so Node can connect to the address it names.
    const result = await withInstaller([base(recordedFor("127.0.0.1")), stubs, made].join("\n"));
    const routing = path.join(result.work, "etc", "main", "routing");
    const ca = path.join(routing, "site-ca", "ca.crt");
    const other = await temporary();
    const authority = path.join(routing, "site-ca");
    const host = await signed(authority, other, "bank", "DNS:bank.example.com");
    const localhost = await signed(authority, other, "localhost", "DNS:localhost");
    const neighbour = await signed(authority, other, "neighbour", "IP:127.0.0.2");
    const ipv6 = await signed(authority, other, "ipv6", "IP:::1");
    for (const certificate of [host, localhost, neighbour, ipv6]) {
      expect(await verify(ca, certificate)).toContain("permitted subtree violation");
    }
    const caText = await readFile(ca);
    // Its own site certificate, at its own address: accepted.
    const own = await serve(
      "127.0.0.1",
      path.join(routing, "site", "site.crt"),
      path.join(routing, "site", "site.key"),
    );
    expect(await handshake({ host: "127.0.0.1", port: own.port, ca: [caText] })).toBe("connected");
    own.server.close();
    // Another address, as a member's device would reach it: refused by the constraint.
    const theirs = await serve("127.0.0.2", neighbour, neighbour.replace(/crt$/u, "key"));
    expect(await handshake({ host: "127.0.0.2", port: theirs.port, ca: [caText] })).toBe(
      "permitted subtree violation",
    );
    theirs.server.close();
    // A host name: refused by the constraint too.
    const named = await serve("127.0.0.1", localhost, localhost.replace(/crt$/u, "key"));
    expect(
      await handshake({
        host: "127.0.0.1",
        port: named.port,
        servername: "localhost",
        ca: [caText],
      }),
    ).toBe("permitted subtree violation");
    named.server.close();
  });
});

// --- The checks of the served certificate (§3, §7) -------------------------------------------------------

describe("acme-check.mjs and tls-check.mjs with an address", () => {
  it("read an address, with or without its port, as one name, and nothing else as an address", () => {
    expect(addressHost(ADDRESS)).toEqual({ address: ADDRESS, port: undefined });
    expect(addressHost(`${ADDRESS}:8443`)).toEqual({ address: ADDRESS, port: 8443 });
    for (const value of [
      "192.168.1.256",
      "192.168.1.10:0",
      "192.168.1.10:65536",
      "10.0.0",
      "ekklesia.example.org",
    ])
      expect(addressHost(value)).toBeNull();
    expect(hostValid(`${ADDRESS}:8443`)).toBe(true);
    expect(hostValid("../etc/passwd")).toBe(false);
    const leaf = (names: string) => ({ subjectAltName: names }) as unknown as X509Certificate;
    expect(namesAre(leaf(`IP Address:${ADDRESS}`), [ADDRESS, `${ADDRESS}:8443`])).toBe(true);
    expect(namesAre(leaf(`IP Address:${ADDRESS}, IP Address:${ADDRESS}`), [ADDRESS])).toBe(false);
    expect(namesAre(leaf(`DNS:${ADDRESS}`), [ADDRESS])).toBe(false);
    expect(namesAre(leaf("IP Address:192.168.1.11"), [ADDRESS])).toBe(false);
    expect(namesAre(leaf(`IP Address:${ADDRESS}, DNS:storage.example.org`), [ADDRESS])).toBe(false);
  });

  it("check the site certificate stored and served, each port as itself, with no SNI", async () => {
    const result = await withInstaller([base(recordedFor("127.0.0.1")), stubs, made].join("\n"));
    const routing = path.join(result.work, "etc", "main", "routing");
    const ca = path.join(routing, "site-ca", "ca.crt");
    const certificate = path.join(routing, "site", "site.crt");
    const key = path.join(routing, "site", "site.key");
    const endpoint = path.join(await temporary(), "endpoint.conf");
    await writeFile(
      endpoint,
      "directory=https://acme-v02.api.letsencrypt.org/directory\nissuer=O=Let's Encrypt\n",
    );
    const run = (args: string[]) =>
      execFileAsync("node", args).then(
        ({ stdout }) => ({ code: 0, stdout }),
        (error: { code?: number; stdout?: string }) => ({
          code: error.code ?? 1,
          stdout: error.stdout ?? "",
        }),
      );
    // Stored, as managed_stored_certificates copies it: one file per name.
    const stored = await temporary();
    for (const name of ["127.0.0.1", "127.0.0.1:8443"])
      await writeFile(path.join(stored, `${name}.crt`), await readFile(certificate));
    const fromStorage = await run([
      checkScript,
      "--site",
      ca,
      endpoint,
      "stored",
      stored,
      "127.0.0.1",
      "127.0.0.1:8443",
    ]);
    expect(fromStorage.code).toBe(0);
    expect(fromStorage.stdout).toMatch(
      /^valid 127\.0\.0\.1 \S+ \S+\nvalid 127\.0\.0\.1:8443 \S+ \S+\n$/u,
    );
    // Served: the Dashboard's port, and object storage's on the port its name gives.
    const dashboard = await serve("127.0.0.1", certificate, key);
    const storage = await serve("127.0.0.1", certificate, key);
    const served = await run([
      checkScript,
      "--site",
      ca,
      endpoint,
      "served",
      "127.0.0.1",
      String(dashboard.port),
      "127.0.0.1",
      `127.0.0.1:${storage.port}`,
    ]);
    expect(served.code).toBe(0);
    expect(served.stdout).toMatch(
      new RegExp(
        `^valid 127\\.0\\.0\\.1 \\S+ \\S+\\nvalid 127\\.0\\.0\\.1:${storage.port} \\S+ \\S+\\n$`,
        "u",
      ),
    );
    // No SNI was sent for an address (RFC 6066 has none for it); one is recorded when sent.
    expect(dashboard.names).toEqual([]);
    expect(storage.names).toEqual([]);
    await handshake({
      host: "127.0.0.1",
      port: storage.port,
      servername: "storage.example.org",
      ca: [await readFile(ca)],
    });
    expect(storage.names).toEqual(["storage.example.org"]);
    // tls-check.mjs, as §8's renewal verifies the served site certificate: by the address itself.
    const tls = await run([tlsCheckScript, ca, `tls:127.0.0.1:${dashboard.port}:127.0.0.1`]);
    expect(tls.code).toBe(0);
    expect(tls.stdout).toMatch(/^ok tls:127\.0\.0\.1:\d+:127\.0\.0\.1 [0-9A-F:]+\n$/u);
    const wrong = await run([tlsCheckScript, ca, `tls:127.0.0.1:${dashboard.port}:127.0.0.2`]);
    expect(wrong.code).toBe(1);
    expect(wrong.stdout).toContain("ERR_TLS_CERT_ALTNAME_INVALID");
    expect(dashboard.names).toEqual([]);
    dashboard.server.close();
    storage.server.close();
  });
});

// --- The routing service (§4, §5) ------------------------------------------------------------------------

describe("the routing service of an address-only trial", () => {
  const configured = (recorded: string, port = 8443) =>
    withInstaller(
      [
        base(recorded),
        stubs,
        trialAnswers(ADDRESS, port),
        "ingress_address() { printf '10.249.221.2'; }",
        "managed_caddyfile_content",
        "echo ====",
        "managed_content",
        "echo ====",
        'printf "[%s]\\n" "$(managed_expected_bindings)"',
        "ingress_description; echo; managed_status_words; echo",
      ].join("\n"),
    );

  it("serves the address and its storage port with the site certificate, storage with no cookie and nothing that runs", async () => {
    const result = await configured(RECORDED);
    expect(result.code, result.output).toBe(0);
    const [caddyfile = "", overlay = "", rest = ""] = result.output.split("====\n");
    const tls = "\ttls /etc/caddy/site/site.crt /etc/caddy/site/site.key\n";
    expect(caddyfile).toContain(`\n${ADDRESS} {\n${tls}`);
    expect(caddyfile).toContain(`\n${ADDRESS}:8443 {\n${tls}`);
    // A client sends no server name for an address, and the routing service sees its own address in its
    // container: without a default name, every handshake failed (the installer suite's section W).
    const globals = caddyfile.slice(0, caddyfile.indexOf("\n}\n"));
    expect(globals).toContain(`\tauto_https disable_certs\n`);
    expect(globals).toContain(`\tdefault_sni ${ADDRESS}\n`);
    const storage = caddyfile.slice(caddyfile.indexOf(`\n${ADDRESS}:8443 {\n`));
    const dashboard = caddyfile.slice(
      caddyfile.indexOf(`\n${ADDRESS} {\n`),
      caddyfile.indexOf(`\n${ADDRESS}:8443 {\n`),
    );
    expect(storage).toContain(`@cors_origin header Origin https://${ADDRESS}\n`);
    expect(storage).toContain(
      "\t\theader >Vary Origin\n\t\theader >Content-Security-Policy sandbox\n\t\theader >X-Content-Type-Options nosniff\n",
    );
    expect(storage).toContain(
      "\t\t\theader_up Host {hostport}\n\t\t\theader_up -Cookie\n\t\t\theader_down -Set-Cookie\n",
    );
    expect(storage).not.toContain("header_up Host {host}\n");
    // The Dashboard's site is the example's, unchanged.
    expect(dashboard).not.toMatch(/sandbox|nosniff|Cookie|hostport/u);
    expect(caddyfile.match(/sandbox/gu)).toHaveLength(1);
    // Published: 80, 443 and the storage port, on the address alone.
    expect(overlay).toContain(
      [
        "    ports:",
        "      - target: 80",
        '        published: "80"',
        `        host_ip: ${ADDRESS}`,
        "        protocol: tcp",
        "      - target: 443",
        '        published: "443"',
        `        host_ip: ${ADDRESS}`,
        "        protocol: tcp",
        "      - target: 8443",
        '        published: "8443"',
        `        host_ip: ${ADDRESS}`,
        "        protocol: tcp",
        "    networks:",
      ].join("\n"),
    );
    expect(overlay).toContain(`published on ${ADDRESS} ports 80, 443 and 8443 alone.`);
    expect(rest).toContain(
      `[${ADDRESS}:443/443/tcp ${ADDRESS}:80/80/tcp ${ADDRESS}:8443/8443/tcp ]`,
    );
    expect(rest).toContain(
      `the managed proxy, published on ${ADDRESS} ports 80, 443 and 8443 alone, answering nothing until publish (private-ca)`,
    );
    expect(rest).toContain(`on ${ADDRESS}, TCP ports 80, 443 and 8443: closed until publish`);
  });

  it("lists the bindings in Docker's order for any storage port, and leaves an installation with host names as it was", async () => {
    const low = await configured(recordedFor(ADDRESS, 1080), 1080);
    expect(low.output).toContain(
      `[${ADDRESS}:1080/1080/tcp ${ADDRESS}:443/443/tcp ${ADDRESS}:80/80/tcp ]`,
    );
    const named = RECORDED.replace(
      `hostnames=${ADDRESS} ${ADDRESS}:8443`,
      "hostnames=ekklesia.example.org storage.example.org",
    )
      .replace("\\naddress-only=yes", "")
      .replace("\\nstorage-port=8443", "");
    const result = await withInstaller(
      [
        base(named),
        stubs,
        "answers[PROXY]=caddy; answers[HOSTNAME]=ekklesia.example.org; answers[STORAGE_HOSTNAME]=storage.example.org; answers[ORIGINS]=same",
        "ingress_address() { printf '10.249.221.2'; }",
        "managed_caddyfile_content",
        "echo ====",
        'printf "[%s]\\n" "$(managed_expected_bindings)"',
        "managed_content | grep -c ' published: '",
      ].join("\n"),
    );
    const [caddyfile = "", rest = ""] = result.output.split("====\n");
    expect(caddyfile).toContain("header_up Host {host}\n");
    expect(caddyfile).not.toMatch(/sandbox|nosniff|-Cookie|hostport|default_sni/u);
    expect(rest).toBe(`[${ADDRESS}:443/443/tcp ${ADDRESS}:80/80/tcp ]\n2\n`);
  });

  it("is marked as a trial wherever the installation is reported (§6)", async () => {
    const result = await withInstaller(
      [
        base(RECORDED),
        stubs,
        trialAnswers(),
        'printf "%s\\n" "$TRIAL_WORDS"',
        "managed_published() { return 1; }; acme_check() { :; }; say_failures() { :; }; managed_record_events() { :; }; refresh_managed_report() { :; }; site_words() { echo SITE; }; owner_pending=0",
        "report_managed_readiness",
      ].join("\n"),
    );
    expect(result.output).toContain(
      "Trial installation, reached by its address only: for trying Ekklesia, not for a church's real data.\n" +
        "Trial installation, reached by its address only: for trying Ekklesia, not for a church's real data.\n" +
        `Reached at https://${ADDRESS}/ alone, by each device that trusts its site CA (ADR 0125).\n`,
    );
    expect(result.output).toContain(
      `The managed proxy serves the installation on ${ADDRESS}, TCP ports 80, 443 and 8443 alone`,
    );
    expect(result.output).toContain("nothing answers on port 80, 443 or 8443.");
    // Doctor says it in the same words (core/src/diagnostics/managed-proxy-check.ts).
    const doctor = await readFile(
      path.join(repositoryRoot, "core", "src", "diagnostics", "managed-proxy-check.ts"),
      "utf8",
    );
    const words = /^readonly TRIAL_WORDS="(.*)"$/mu.exec(
      await readFile(installerFile, "utf8"),
    )?.[1];
    expect(words).toBeDefined();
    expect(doctor).toContain(`"${words}"`);
  });
});
