import { execFile } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { connect, createServer } from "node:tls";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { namesAre } from "../deploy/scripts/acme-check.mjs";

/**
 * CERTIFICATES=private-ca, the managed proxy's own site CA (ADR 0112 §3a, §7, §8; slice S3b-4), with
 * Docker stubbed: the answers and their refusals; the site CA, name-constrained to exactly the host
 * names, made once by the tls step and never again; the site certificate it signs and §8's renewal
 * keeps; the routing service's two configurations and overlay, which never see the CA's key;
 * acme-check.mjs judging the site certificate against the site CA alone; and `site-ca export`. The
 * whole path, with the routing service serving it, is proved by scripts/test-installer.sh.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const installerFile = path.join(repositoryRoot, "deploy", "ekklesia-install");
const checkScript = path.join(repositoryRoot, "deploy", "scripts", "acme-check.mjs");
const execFileAsync = promisify(execFile);
const scratch: string[] = [];

afterAll(async () => {
  await Promise.all(scratch.map((directory) => rm(directory, { recursive: true, force: true })));
});

async function temporary(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-private-ca-"));
  scratch.push(directory);
  return directory;
}

const INSTALLATION = "0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const HOSTS = ["ekklesia.example.org", "storage.example.org"];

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
  // Nothing here may reach Docker: a call is a failure the tests see.
  'docker() { printf "docker called: %s\\n" "$*" >&2; return 1; }',
].join("\n");

const RECORDED = [
  "proxy=caddy",
  "origins=same",
  "dashboard-hostname=",
  "private=yes",
  `hostnames=${HOSTS.join(" ")}`,
  "ingress-subnet=10.249.221.0/24",
  "certificates=private-ca",
  "listen-address=192.168.1.10",
  "public-subnet=10.249.222.0/24",
].join("\\n");

const base = (recorded = RECORDED) =>
  [
    `checkout=${JSON.stringify(repositoryRoot)}; scripts_directory="$checkout/deploy/scripts"`,
    `instance=main; project=ekklesia-main; install_id=${INSTALLATION}; source_revision=rev`,
    'etc_root="$WORK/etc"; state_root="$WORK/state"; etc_directory="$etc_root/main"; state_directory="$state_root/main"',
    'mkdir -p "$etc_directory" "$state_directory/steps" "$state_directory/logs"',
    // Unprivileged, as CI runs it: ownership is the host's, never what these tests prove.
    "chown() { :; }",
    'ensure_directory() { mkdir -p -- "$3"; chmod "$1" -- "$3"; }',
    'stat() { command stat "$@" | sed -E "s/^$(id -u) /0 /"; }',
    recorded ? `printf '%b\\n' ${JSON.stringify(recorded)} >"$etc_directory/network"` : "",
    "answers[PROXY]=caddy; answers[ORIGINS]=same; answers[HOSTNAME]=ekklesia.example.org; answers[STORAGE_HOSTNAME]=storage.example.org",
  ].join("\n");

/** The tls step's part for private-ca: the site CA, then the site certificate. */
const made = "ensure_site_authority >/dev/null\nrenew_due_certificates >/dev/null";

async function openssl(...args: string[]): Promise<string> {
  return (await execFileAsync("openssl", args)).stdout;
}

// --- Answers (ADR 0112 §1, §3a) --------------------------------------------------------------------------

describe("the private-ca answers", () => {
  const answered = (extra: string, recorded = "") =>
    withInstaller(
      [
        base(recorded),
        stubs,
        "answers[LISTEN_ADDRESS]=192.168.1.10; answers[CERTIFICATES]=private-ca",
        extra,
        "resolve_managed_answers && echo resolved",
      ].join("\n"),
    );

  it("serve private mode, on a private address", async () => {
    const result = await answered("answers[PRIVATE]=yes");
    expect(result.output).toContain("resolved");
    expect(result.code).toBe(0);
  });

  it("are refused on a public path, which keeps publicly trusted certificates", async () => {
    const result = await answered("answers[PRIVATE]=no");
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(
      "CERTIFICATES=private-ca is for private installations alone (PRIVATE=yes, ADR 0112 §3a)",
    );
  });

  it("refuse DNS-01's answers, and never change the mode a later run names", async () => {
    const dns = await answered("answers[PRIVATE]=yes; answers[DNS_PROVIDER]=cloudflare");
    expect(dns.code).not.toBe(0);
    expect(dns.output).toContain("DNS_PROVIDER is only for CERTIFICATES=dns-01");
    const other = await withInstaller(
      [
        base(RECORDED),
        stubs,
        "answers[PRIVATE]=yes; answers[LISTEN_ADDRESS]=192.168.1.10; answers[CERTIFICATES]=dns-01",
        "resolve_managed_answers && echo resolved",
      ].join("\n"),
    );
    expect(other.code).not.toBe(0);
    expect(other.output).toContain(
      "CERTIFICATES differs from what instance main was installed with (private-ca)",
    );
  });

  it("are offered to HTTP-01's refusal in private mode", async () => {
    const result = await withInstaller(
      [
        base(""),
        stubs,
        "answers[PRIVATE]=yes; answers[LISTEN_ADDRESS]=192.168.1.10; answers[CERTIFICATES]=http-01",
        "resolve_managed_answers",
      ].join("\n"),
    );
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("With PRIVATE=yes choose dns-01 or private-ca.");
  });
});

// --- The site CA and the site certificate (§3a, §8) -----------------------------------------------------

describe("the site CA", () => {
  it("is constrained, critically, to exactly the installation's host names, its key root's and 600 in a 700 directory", async () => {
    const result = await withInstaller([base(), stubs, made, "echo made"].join("\n"));
    expect(result.output).toContain("made");
    const directory = path.join(result.work, "etc", "main", "routing", "site-ca");
    const text = await openssl("x509", "-noout", "-text", "-in", path.join(directory, "ca.crt"));
    // Exactly the host names, and no IP address at all (Ekklesia-Security #23).
    expect(text).toMatch(
      /X509v3 Name Constraints: critical\n\s+Permitted:\n\s+DNS:ekklesia\.example\.org\n\s+DNS:storage\.example\.org\n\s+Excluded:\n\s+IP:0\.0\.0\.0\/0\.0\.0\.0\n\s+IP:0:0:0:0:0:0:0:0\/0:0:0:0:0:0:0:0\n/u,
    );
    expect(text).toMatch(/Subject: CN ?= ?Site CA for ekklesia\.example\.org\n/u);
    expect(text).toMatch(/X509v3 Basic Constraints: critical\n\s+CA:TRUE, pathlen:0/u);
    expect((await stat(path.join(directory, "ca.key"))).mode & 0o777).toBe(0o600);
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
    // The installation CA is another: it never signs what browsers are served.
    expect(text).not.toContain("installation CA");
  });

  it("is made for a host name too long for a certificate's name, its name cut to fit and its constraints exact", async () => {
    // 66 characters: "Site CA for " and it are 78, past the 64 a certificate's common name may hold.
    const long = `${"a".repeat(32)}-${"b".repeat(16)}.church.example.org`;
    const recorded = RECORDED.replace(
      `hostnames=${HOSTS.join(" ")}`,
      `hostnames=${long} storage.example.org`,
    );
    const result = await withInstaller(
      [
        base(recorded),
        stubs,
        made,
        "echo made",
        // A rotation's new CA is named with its date, which stays whole.
        `dated="$(fitted_common_name "$(site_ca_common_name)" " 2026-12-16")"`,
        'printf "dated=%s|%s\\n" "${#dated}" "$dated"',
      ].join("\n"),
    );
    expect(result.output).toContain("made");
    const text = await openssl(
      "x509",
      "-noout",
      "-text",
      "-in",
      path.join(result.work, "etc", "main", "routing", "site-ca", "ca.crt"),
    );
    const expected = `Site CA for ${long}`.slice(0, 61);
    expect(text).toContain(`Subject: CN = ${expected}...\n`);
    expect(`${expected}...`).toHaveLength(64);
    expect(text).toMatch(
      new RegExp(
        `Permitted:\\n\\s+DNS:${long.replaceAll(".", "\\.")}\\n\\s+DNS:storage\\.example\\.org\\n`,
        "u",
      ),
    );
    expect(result.output).toContain(`dated=64|${`Site CA for ${long}`.slice(0, 50)}... 2026-12-16`);
    // The site certificate, issued from it, names the host name in full where browsers read it.
    const site = new X509Certificate(
      await readFile(path.join(result.work, "etc", "main", "routing", "site", "site.crt")),
    );
    expect(site.subjectAltName).toBe(`DNS:${long}, DNS:storage.example.org`);
  });

  it("signs the site certificate for exactly the host names, for at most 397 days, renewed in its last third", async () => {
    const result = await withInstaller([base(), stubs, made].join("\n"));
    expect(result.code).toBe(0);
    const site = path.join(result.work, "etc", "main", "routing", "site");
    const certificate = new X509Certificate(await readFile(path.join(site, "site.crt")));
    expect(certificate.subjectAltName).toBe(HOSTS.map((host) => `DNS:${host}`).join(", "));
    const days = (Date.parse(certificate.validTo) - Date.parse(certificate.validFrom)) / 86_400_000;
    expect(days).toBeLessThanOrEqual(397);
    expect(days).toBeGreaterThan(396);
    const authority = new X509Certificate(
      await readFile(path.join(result.work, "etc", "main", "routing", "site-ca", "ca.crt")),
    );
    expect(certificate.verify(authority.publicKey)).toBe(true);
    expect((await stat(path.join(site, "site.key"))).mode & 0o777).toBe(0o600);
    // §8's leaves: the site certificate is one, with private-ca alone.
    const leaves = await withInstaller([base(), stubs, "internal_leaves"].join("\n"));
    expect(leaves.output.trim().split("\n")).toEqual(["postgres", "object-storage", "site"]);
    const without = await withInstaller(
      [base(RECORDED.replace("private-ca", "dns-01")), stubs, "internal_leaves"].join("\n"),
    );
    expect(without.output.trim().split("\n")).toEqual(["postgres", "object-storage"]);
  });

  it("refuses, as OpenSSL and Node verify, a certificate it signs for any other name", async () => {
    const result = await withInstaller([base(), stubs, made].join("\n"));
    const directory = path.join(result.work, "etc", "main", "routing", "site-ca");
    const other = await temporary();
    const file = (name: string) => path.join(other, name);
    await writeFile(
      file("ext.cnf"),
      "subjectAltName = DNS:bank.example.com\nbasicConstraints = CA:FALSE\nextendedKeyUsage = serverAuth\n",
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
      file("other.key"),
      "-out",
      file("other.csr"),
      "-subj",
      "/CN=bank.example.com",
    );
    await openssl(
      "x509",
      "-req",
      "-in",
      file("other.csr"),
      "-CA",
      path.join(directory, "ca.crt"),
      "-CAkey",
      path.join(directory, "ca.key"),
      "-CAcreateserial",
      "-days",
      "30",
      "-extfile",
      file("ext.cnf"),
      "-out",
      file("other.crt"),
    );
    const verified = await execFileAsync("openssl", [
      "verify",
      "-CAfile",
      path.join(directory, "ca.crt"),
      file("other.crt"),
    ]).catch((error: { stdout?: string; stderr?: string }) => error);
    expect(`${verified.stdout ?? ""}${verified.stderr ?? ""}`).toContain(
      "permitted subtree violation",
    );
    // Node's TLS, as a member's Node client would connect: refused by the constraint.
    const server = createServer({
      cert: await readFile(file("other.crt")),
      key: await readFile(file("other.key")),
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const error = await new Promise<string>((resolve) => {
      const socket = connect({
        host: "127.0.0.1",
        port,
        servername: "bank.example.com",
        ca: [readFileSync(path.join(directory, "ca.crt"))],
      });
      socket.once("secureConnect", () => {
        socket.destroy();
        resolve("connected");
      });
      socket.once("error", (failure: Error) => resolve(failure.message));
    });
    server.close();
    expect(error).toBe("permitted subtree violation");
  });

  it("refuses, as OpenSSL and Node verify, a certificate it signs for any IP address (Ekklesia-Security #23)", async () => {
    // RFC 5280: a name form with no subtree of its own is not constrained at all. A site CA that
    // permitted only host names would therefore sign, for every device that trusts it, a certificate
    // for any address: a router's or a NAS's admin page. Its constraint excludes every address.
    const result = await withInstaller([base(), stubs, made].join("\n"));
    const directory = path.join(result.work, "etc", "main", "routing", "site-ca");
    const other = await temporary();
    const file = (name: string) => path.join(other, name);
    const signFor = async (name: string, alternativeName: string) => {
      await writeFile(
        file(`${name}.cnf`),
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
        file(`${name}.key`),
        "-out",
        file(`${name}.csr`),
        "-subj",
        `/CN=${name}`,
      );
      await openssl(
        "x509",
        "-req",
        "-in",
        file(`${name}.csr`),
        "-CA",
        path.join(directory, "ca.crt"),
        "-CAkey",
        path.join(directory, "ca.key"),
        "-CAcreateserial",
        "-days",
        "30",
        "-extfile",
        file(`${name}.cnf`),
        "-out",
        file(`${name}.crt`),
      );
      const verified = await execFileAsync("openssl", [
        "verify",
        "-CAfile",
        path.join(directory, "ca.crt"),
        file(`${name}.crt`),
      ]).catch((error: { stdout?: string; stderr?: string }) => error);
      return `${verified.stdout ?? ""}${verified.stderr ?? ""}`;
    };
    expect(await signFor("router", "IP:192.168.1.1")).toContain("excluded subtree violation");
    expect(await signFor("loopback", "IP:127.0.0.1")).toContain("excluded subtree violation");
    expect(await signFor("ipv6", "IP:fd00::1")).toContain("excluded subtree violation");
    // Node's TLS, connecting to the address itself as a browser would: refused by the constraint.
    const server = createServer({
      cert: await readFile(file("loopback.crt")),
      key: await readFile(file("loopback.key")),
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const error = await new Promise<string>((resolve) => {
      const socket = connect({
        host: "127.0.0.1",
        port,
        ca: [readFileSync(path.join(directory, "ca.crt"))],
      });
      socket.once("secureConnect", () => {
        socket.destroy();
        resolve("connected");
      });
      socket.once("error", (failure: Error) => resolve(failure.message));
    });
    server.close();
    expect(error).toBe("excluded subtree violation");
  });

  it("is made once: never again on a later run, and a recorded installation without it stops", async () => {
    const work = await temporary();
    const first = await withInstaller([base(), stubs, made].join("\n"), work);
    expect(first.code).toBe(0);
    const ca = path.join(work, "etc", "main", "routing", "site-ca", "ca.crt");
    const before = await readFile(ca, "utf8");
    const again = await withInstaller([base(), stubs, made].join("\n"), work);
    expect(again.code).toBe(0);
    expect(await readFile(ca, "utf8")).toBe(before);
    await rm(ca);
    const damaged = await withInstaller(
      [
        base(),
        stubs,
        'sh "$scripts_directory/init-tls.sh" "$(tls_directory)" >/dev/null 2>&1 || true',
        "damaged_material",
      ].join("\n"),
      work,
    );
    expect(damaged.output).not.toContain("the installation CA's");
    expect(damaged.output).toContain("the site CA (");
    expect(damaged.output).toContain("a new one would have to be trusted again by every device");
  });

  it("puts a renewed site certificate in place before publish with no restart, and names the site CA when it renews", async () => {
    const result = await withInstaller(
      [
        base(),
        stubs,
        made,
        // Due now: the certificate's key no longer matches, as §8 treats any reason it is due.
        'mv "$etc_directory/routing/site/site.key" "$WORK/old.key"',
        'openssl ecparam -name prime256v1 -genkey -noout -out "$etc_directory/routing/site/site.key" 2>/dev/null',
        "renew_due_certificates",
      ].join("\n"),
    );
    expect(result.output).toContain("site: it is not for its key; renewing it from the site CA.");
    expect(result.output).toContain(
      "site: in place. The sites are not published yet; the routing service serves it from publish on.",
    );
    expect(result.output).not.toContain("docker called");
  });

  it("is kept by backups (routing/ is kept; only routing/dns is never)", async () => {
    const installer = await readFile(installerFile, "utf8");
    expect(installer).toMatch(/^readonly BACKUP_CONFIGURATION_DIRECTORIES=\(.*\brouting\b.*\)$/mu);
    const never = /^readonly BACKUP_NEVER=\((.*)\)$/mu.exec(installer)?.[1] ?? "";
    expect(never.split(" ")).not.toContain("routing");
    expect(never).not.toContain("site");
  });
});

// --- Configuration (§2, §3a) ----------------------------------------------------------------------------

describe("the routing service's configurations with private-ca", () => {
  it("answer nothing before publish, obtain nothing, serve the site certificate once published, and never mount the CA", async () => {
    const result = await withInstaller(
      [
        base(),
        stubs,
        "ingress_address() { printf '10.249.221.2'; }",
        'printf "%s\\n" "$(managed_challenge_content)"',
        "echo ====",
        "managed_caddyfile_content",
        "echo ====",
        "managed_content",
      ].join("\n"),
    );
    expect(result.code).toBe(0);
    const [challengeText = "", caddyfile = "", overlay = ""] = result.output.split("====\n");
    const challenge = JSON.parse(challengeText);
    expect(Object.keys(challenge.apps)).toEqual(["http"]);
    expect(Object.keys(challenge.apps.http.servers)).toEqual(["health"]);
    expect(caddyfile).toContain("\tadmin off\n\tpersist_config off\n\tauto_https disable_certs\n");
    expect(caddyfile).not.toContain("cert_issuer");
    expect(caddyfile).not.toContain("acme");
    for (const host of HOSTS) {
      expect(caddyfile).toContain(
        `${host} {\n\ttls /etc/caddy/site/site.crt /etc/caddy/site/site.key\n`,
      );
    }
    expect(overlay).toMatch(
      /source: .*\/etc\/main\/routing\/site\n {8}target: \/etc\/caddy\/site\n {8}read_only: true\n/u,
    );
    expect(overlay).not.toContain("site-ca");
    expect(overlay).not.toContain("/run/ekklesia-dns");
  });

  it("describe it as closed until publish, with nothing answering", async () => {
    const result = await withInstaller(
      [base(), stubs, "ingress_description; echo; managed_status_words"].join("\n"),
    );
    expect(result.output).toContain(
      "the managed proxy, published on 192.168.1.10 ports 80 and 443 alone, answering nothing until publish (private-ca)",
    );
    expect(result.output).toContain("closed until publish (private-ca: nothing answers)");
  });

  it("leave the other modes' configurations exactly as they were", async () => {
    const http = await withInstaller(
      [
        base(RECORDED.replace("private-ca", "http-01").replace("private=yes", "private=no")),
        stubs,
        'printf "%s\\n" "$(managed_challenge_content)"',
      ].join("\n"),
    );
    const challenge = JSON.parse(http.output);
    expect(Object.keys(challenge.apps)).toEqual(["http", "tls"]);
    expect(http.output).toContain('\n    }},\n    "tls": {\n      "certificates": {"automate": ');
  });
});

// --- acme-check.mjs --site (§2, §6) ---------------------------------------------------------------------

describe("acme-check.mjs with the site CA", () => {
  const endpoint = async () => {
    const directory = await temporary();
    const file = path.join(directory, "endpoint.conf");
    await writeFile(
      file,
      "directory=https://acme-v02.api.letsencrypt.org/directory\nissuer=O=Let's Encrypt\n",
    );
    return file;
  };

  it("is run at publish with the time one check takes, though nothing is waited for", async () => {
    // The check's container answers after a second, through the installer's own docker wrapper and its
    // deadline; anything else asked of Docker fails.
    const work = await temporary();
    await mkdir(path.join(work, "bin"));
    await writeFile(
      path.join(work, "bin", "docker"),
      [
        "#!/bin/sh",
        'case "$*" in',
        "*acme-check.mjs*)",
        "  sleep 1",
        ...HOSTS.map((host) => `  echo "valid ${host} 2026-12-01T00:00:00Z 2027-12-01T00:00:00Z"`),
        "  ;;",
        "*) exit 1 ;;",
        "esac",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );
    const result = await withInstaller(
      [
        base(),
        // The installer's wrapper, kept from the stubs' docker, which fails every call while the site CA
        // and certificate are made.
        "eval \"$(declare -f docker | sed '1s/^docker/installer_docker/')\"",
        stubs,
        made,
        "eval \"$(declare -f installer_docker | sed '1s/^installer_docker/docker/')\"",
        'PATH="$WORK/bin:$PATH"; image_tag=ekklesia-test; mkdir -p "$etc_directory/managed-proxy"',
        "fault_point() { :; }; restart_managed_routing() { echo RESTARTED; }; managed_check_served() { :; }",
        "act_managed_publish",
      ].join("\n"),
      work,
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      "The site certificate, from the site CA, checked by name, chain, issuer and date:",
    );
    expect(result.output).toContain("RESTARTED");
    expect(result.output).not.toContain("NOT verified");
  });

  it("judges the site certificate against the site CA alone: every host name, its issuer, its chain", async () => {
    const result = await withInstaller([base(), stubs, made].join("\n"));
    const etc = path.join(result.work, "etc", "main", "routing");
    const stored = await temporary();
    for (const host of HOSTS) {
      await writeFile(
        path.join(stored, `${host}.crt`),
        await readFile(path.join(etc, "site", "site.crt")),
      );
    }
    const run = (args: string[]) =>
      execFileAsync("node", [checkScript, ...args]).then(
        ({ stdout }) => ({ code: 0, stdout }),
        (error: { code?: number; stdout?: string }) => ({
          code: error.code ?? 1,
          stdout: error.stdout ?? "",
        }),
      );
    const file = await endpoint();
    const site = await run([
      "--site",
      path.join(etc, "site-ca", "ca.crt"),
      file,
      "stored",
      stored,
      ...HOSTS,
    ]);
    expect(site.code).toBe(0);
    expect(site.stdout).toMatch(
      /^valid ekklesia\.example\.org \S+ \S+\nvalid storage\.example\.org /u,
    );
    // Without the site CA, the same certificate is judged as a public one, and fails.
    const publicly = await run([file, "stored", stored, HOSTS[0] ?? ""]);
    expect(publicly.code).toBe(1);
    expect(publicly.stdout).toBe("failed ekklesia.example.org names\n");
    // Another CA's site certificate, or a host name it does not carry, never passes.
    const other = await withInstaller([base(), stubs, made].join("\n"));
    const otherCa = path.join(other.work, "etc", "main", "routing", "site-ca", "ca.crt");
    const stranger = await run(["--site", otherCa, file, "stored", stored, ...HOSTS]);
    expect(stranger.code).toBe(1);
    // Another installation's site CA has the same name, so it fails at its signature: the chain.
    expect(stranger.stdout).toContain("failed ekklesia.example.org chain");
    const fewer = await run([
      "--site",
      path.join(etc, "site-ca", "ca.crt"),
      file,
      "stored",
      stored,
      HOSTS[0] ?? "",
    ]);
    expect(fewer.stdout).toBe("failed ekklesia.example.org names\n");
    // The site CA's key is never a CA certificate it accepts.
    const keyed = await run([
      "--site",
      path.join(etc, "site", "site.crt"),
      file,
      "stored",
      stored,
      ...HOSTS,
    ]);
    expect(keyed.code).toBe(2);
    expect(keyed.stdout).toBe("failed the site CA's certificate could not be read\n");
  });

  it("finds every host name in the site certificate exactly once: one named twice for another it lacks fails", async () => {
    // As the names alone: the complete set, in any order, and nothing named twice, missing or extra.
    const leaf = (names: string) => ({ subjectAltName: names }) as unknown as X509Certificate;
    const [first = "", second = ""] = HOSTS;
    expect(namesAre(leaf(`DNS:${first}, DNS:${second}`), HOSTS)).toBe(true);
    expect(namesAre(leaf(`DNS:${second}, DNS:${first}`), HOSTS)).toBe(true);
    expect(namesAre(leaf(`DNS:${first}`), [first])).toBe(true);
    expect(namesAre(leaf(`DNS:${first}, DNS:${first}`), HOSTS)).toBe(false);
    expect(namesAre(leaf(`DNS:${second}, DNS:${second}`), HOSTS)).toBe(false);
    expect(namesAre(leaf(`DNS:${first}, DNS:${first}`), [first])).toBe(false);
    expect(namesAre(leaf(`DNS:${first}`), HOSTS)).toBe(false);
    expect(namesAre(leaf(`DNS:${first}, DNS:other.example.org`), HOSTS)).toBe(false);
    expect(namesAre(leaf(`DNS:${first}, DNS:${second}, DNS:other.example.org`), HOSTS)).toBe(false);
    expect(namesAre(leaf(""), HOSTS)).toBe(false);

    // As the stored check judges it before publish: a certificate the site CA itself signed, within its
    // constraints, naming the first host name twice and the second not at all, fails for both.
    const result = await withInstaller([base(), stubs, made].join("\n"));
    const authority = path.join(result.work, "etc", "main", "routing", "site-ca");
    const work = await temporary();
    const file = (name: string) => path.join(work, name);
    await writeFile(
      file("ext.cnf"),
      `subjectAltName = DNS:${first}, DNS:${first}\nbasicConstraints = CA:FALSE\nextendedKeyUsage = serverAuth\n`,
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
      file("twice.key"),
      "-out",
      file("twice.csr"),
      "-subj",
      `/CN=${first}`,
    );
    await openssl(
      "x509",
      "-req",
      "-in",
      file("twice.csr"),
      "-CA",
      path.join(authority, "ca.crt"),
      "-CAkey",
      path.join(authority, "ca.key"),
      "-set_serial",
      "7",
      "-days",
      "30",
      "-extfile",
      file("ext.cnf"),
      "-out",
      file("twice.crt"),
    );
    expect(new X509Certificate(await readFile(file("twice.crt"))).subjectAltName).toBe(
      `DNS:${first}, DNS:${first}`,
    );
    const stored = await temporary();
    for (const host of HOSTS) {
      await writeFile(path.join(stored, `${host}.crt`), await readFile(file("twice.crt")));
    }
    const judged = await execFileAsync("node", [
      checkScript,
      "--site",
      path.join(authority, "ca.crt"),
      await endpoint(),
      "stored",
      stored,
      ...HOSTS,
    ]).then(
      ({ stdout }) => ({ code: 0, stdout }),
      (error: { code?: number; stdout?: string }) => ({
        code: error.code ?? 1,
        stdout: error.stdout ?? "",
      }),
    );
    expect(judged.code).toBe(1);
    expect(judged.stdout).toBe(`failed ${first} names\nfailed ${second} names\n`);
  });
});

// --- site-ca export (§3a) -------------------------------------------------------------------------------

describe("site-ca export", () => {
  const exported = (work: string, out: string, recorded = RECORDED) =>
    withInstaller(
      [
        base(recorded),
        stubs,
        "require_root() { :; }; take_lock() { :; }; set_installation_id() { :; }",
        'installation_id() { printf \'%s\' "$install_id"; }; owned_directory() { [[ -d "$1" ]]; }',
        recorded === RECORDED ? made : "",
        `site_ca_out=${JSON.stringify(out)}`,
        "command_site_ca_export",
      ].join("\n"),
      work,
    );

  it("writes the public certificate alone, readable, and says its fingerprint here", async () => {
    const work = await temporary();
    const out = path.join(await temporary(), "site-ca.crt");
    const result = await exported(work, out);
    expect(result.code).toBe(0);
    const written = await readFile(out, "utf8");
    expect(written).toMatch(/^-----BEGIN CERTIFICATE-----\n[\s\S]+\n-----END CERTIFICATE-----\n$/u);
    expect(written).not.toContain("PRIVATE KEY");
    expect((await stat(out)).mode & 0o777).toBe(0o644);
    const authority = new X509Certificate(
      await readFile(path.join(work, "etc", "main", "routing", "site-ca", "ca.crt")),
    );
    expect(new X509Certificate(written).fingerprint256).toBe(authority.fingerprint256);
    expect(result.output).toContain(`  ${authority.fingerprint256}\n`);
    expect(result.output).toContain("the public certificate alone, never its key");
  });

  it("refuses an installation without private-ca, a link, and a place inside the installation", async () => {
    const work = await temporary();
    const out = path.join(await temporary(), "site-ca.crt");
    const none = await exported(work, out, RECORDED.replace("private-ca", "dns-01"));
    expect(none.code).not.toBe(0);
    expect(none.output).toContain("does not use CERTIFICATES=private-ca, so it has no site CA");
    const linked = path.join(await temporary(), "link.crt");
    await symlink(path.join(work, "elsewhere"), linked);
    const link = await exported(await temporary(), linked);
    expect(link.code).not.toBe(0);
    expect(link.output).toContain("--out names something other than a regular file");
    const insideWork = await temporary();
    await mkdir(path.join(insideWork, "etc", "main"), { recursive: true });
    const inside = await exported(insideWork, path.join(insideWork, "etc", "main", "ca.crt"));
    expect(inside.code).not.toBe(0);
    expect(inside.output).toContain("--out names a file inside the installation's own directories");
  });

  it("is a command of its own", async () => {
    const installer = await readFile(installerFile, "utf8");
    expect(installer).toContain(
      "ekklesia-install site-ca export --out FILE [--answers FILE] [--instance NAME]",
    );
  });
});

// --- Rotating the site CA (§8; slice S3b-4b) ------------------------------------------------------------

describe("ca-rotate --site", () => {
  const command = [
    "require_root() { :; }; take_lock() { :; }; owned_directory() { :; }",
    'installation_id() { printf "%s" "$install_id"; }; set_installation_id() { :; }',
    "step_recorded_inputs() { printf recorded; }; add_ingress_overlay() { :; }",
    "write_certificates_report() { :; }",
    // Unprivileged, as CI runs it: ownership is the host's, never what these tests prove.
    'install() { local a=(); while (($#)); do case "$1" in -o | -g) shift 2 ;; *) a+=("$1"); shift ;; esac; done; command install "${a[@]}"; }',
    "rotate_ca=site; rotate_confirm=''; rotate_finish=0",
  ].join("\n");
  const endpoint = async () => {
    const directory = await temporary();
    const file = path.join(directory, "endpoint.conf");
    await writeFile(
      file,
      "directory=https://acme-v02.api.letsencrypt.org/directory\nissuer=O=Let's Encrypt\n",
    );
    return file;
  };

  it("puts the new site CA beside the old, exports it, reissues once confirmed, then trusts it alone", async () => {
    const work = await temporary();
    const step = (script: string) =>
      withInstaller([base(), stubs, command, script].join("\n"), work);
    const ca = path.join(work, "etc", "main", "routing", "site-ca");
    const site = path.join(work, "etc", "main", "routing", "site", "site.crt");
    const fingerprint = async (file: string) =>
      new X509Certificate(await readFile(file)).fingerprint256;
    const count = async (file: string) =>
      (await readFile(file, "utf8")).split("BEGIN CERTIFICATE").length - 1;
    const file = await endpoint();
    const judged = async (authority: string) => {
      const stored = await temporary();
      for (const host of HOSTS) {
        await writeFile(path.join(stored, `${host}.crt`), await readFile(site));
      }
      return execFileAsync("node", [
        checkScript,
        "--site",
        authority,
        file,
        "stored",
        stored,
        ...HOSTS,
      ]).then(
        ({ stdout }) => ({ code: 0, stdout }),
        (error: { code?: number; stdout?: string }) => ({
          code: error.code ?? 1,
          stdout: error.stdout ?? "",
        }),
      );
    };

    expect((await withInstaller([base(), stubs, made].join("\n"), work)).code).toBe(0);
    const old = await fingerprint(path.join(ca, "ca.crt"));
    const before = await readFile(site);

    // Begin: the new CA beside the old in the site CA's trust, the site certificate still the old one's.
    const begin = await step("command_ca_rotate\nrotation_phase site; echo");
    expect(begin.code).toBe(0);
    expect(begin.output).toContain("ekklesia-install site-ca export --instance main --out FILE");
    expect(begin.output).toContain(
      "ekklesia-install ca-rotate --site --instance main --confirm main",
    );
    expect(begin.output).toMatch(/begun\n$/u);
    expect(await count(path.join(ca, "ca.crt"))).toBe(2);
    const next = await fingerprint(path.join(ca, "rotation", "ca.crt"));
    expect(next).not.toBe(old);
    expect(await readFile(site)).toEqual(before);
    // The new CA is constrained, critically, to the same host names, and named with its date.
    const text = await openssl(
      "x509",
      "-noout",
      "-text",
      "-in",
      path.join(ca, "rotation", "ca.crt"),
    );
    expect(text).toContain("X509v3 Name Constraints: critical");
    for (const host of HOSTS) expect(text).toContain(`DNS:${host}`);
    expect(text).toMatch(/Subject: CN *= *Site CA for ekklesia\.example\.org \d{4}-\d{2}-\d{2}\n/u);
    // The checks read the bundle: the old CA's certificate is valid against it.
    const during = await judged(path.join(ca, "ca.crt"));
    expect(during.code).toBe(0);

    // Export gives the new CA, and says its fingerprint; status says both.
    const exported = await step(
      `site_ca_out="$WORK/new-site-ca.crt"; command_site_ca_export; site_words`,
    );
    expect(exported.code).toBe(0);
    expect(await fingerprint(path.join(work, "new-site-ca.crt"))).toBe(next);
    expect(exported.output).toContain("wrote the NEW site CA's certificate");
    expect(exported.output).toContain(next);
    expect(exported.output).toContain(`SHA-256 fingerprint ${old}.`);
    expect(exported.output).toContain(`the new site CA too, SHA-256 fingerprint ${next}`);

    // Finishing before the reissue is refused, and changes nothing.
    const early = await step("rotate_finish=1; rotate_confirm=main; command_ca_rotate");
    expect(early.code).not.toBe(0);
    expect(early.output).toContain(
      "confirm it first (ekklesia-install ca-rotate --site --confirm main)",
    );
    expect(await count(path.join(ca, "ca.crt"))).toBe(2);

    // Confirm: the site certificate is reissued from the new CA; nothing needs the old one after that.
    const confirm = await step("rotate_confirm=main; command_ca_rotate\nrotation_phase site; echo");
    expect(confirm.code).toBe(0);
    expect(confirm.output).toContain("every device that trusts the site CA trusts the new one too");
    expect(confirm.output).toContain("finish the rotation now");
    expect(confirm.output).toMatch(/reissued\n$/u);
    expect(await readFile(site)).not.toEqual(before);
    await openssl("verify", "-CAfile", path.join(ca, "rotation", "ca.crt"), site);
    // Through the bundle still in place, the new CA's certificate is valid too: its issuer is one of them.
    const reissued = await judged(path.join(ca, "ca.crt"));
    expect(reissued.code).toBe(0);
    expect(reissued.stdout).toMatch(/^valid ekklesia\.example\.org /u);

    // Published, with the routing service not running: finishing would end the old CA's trust without
    // verifying what the sites serve, so it is refused, and changes nothing.
    const stopped = await step(
      [
        'mkdir -p "$(managed_directory)"; : >"$(managed_published_file)"',
        "service_container() { :; }",
        "( rotate_finish=1; rotate_confirm=main; command_ca_rotate ) || echo REFUSED",
        "rotation_phase site; echo",
      ].join("\n"),
    );
    expect(stopped.output).toContain(
      "site: the routing service is not running, so what the sites serve cannot be verified",
    );
    expect(stopped.output).toContain("REFUSED\nreissued\n");
    expect(stopped.output).toContain("so the old CA stays trusted.");
    expect(await count(path.join(ca, "ca.crt"))).toBe(2);
    expect((await stat(path.join(ca, "rotation", "ca.crt"))).isFile()).toBe(true);

    // Finish, with the routing service running again and serving the new CA's certificate: at once (the
    // overlap was the devices'), the new CA alone, the old one archived.
    const finish = await step(
      [
        "service_container() { [[ $1 == routing ]] && printf 'c0ffee\\n'; }",
        'verify_served() { printf "served %s against %s\\n" "$1" "${2#"$(site_ca_directory)/"}"; [[ $1 == site ]]; }',
        "rotate_finish=1; rotate_confirm=main; command_ca_rotate",
        "rotation_phase site; echo",
      ].join("\n"),
    );
    // Verified served against the new CA alone before the old one left the trust.
    expect(finish.output).toContain("served site against rotation/ca.crt");
    expect(finish.code).toBe(0);
    expect(finish.output).toContain(
      "every device that trusts the site CA: it may now drop the old CA, and must keep the new one.",
    );
    expect(finish.output).toMatch(/none\n$/u);
    expect(await count(path.join(ca, "ca.crt"))).toBe(1);
    expect(await fingerprint(path.join(ca, "ca.crt"))).toBe(next);
    const archived = await execFileAsync("find", [path.join(ca, "archive"), "-type", "f"]);
    const files = archived.stdout
      .trim()
      .split("\n")
      .map((name) => path.basename(name))
      .sort();
    // The old CA and its key, the rotation's record, and the new CA's public certificate; never the key
    // that signs now.
    expect(files).toEqual(["ca.crt", "previous.crt", "previous.key", "state"]);
    expect((await judged(path.join(ca, "ca.crt"))).code).toBe(0);
  });

  it("is refused without private-ca, and judged against no more than the old CA and the new", async () => {
    const recorded = await withInstaller(
      [
        base(RECORDED.replace("certificates=private-ca", "certificates=http-01")),
        stubs,
        command,
        "command_ca_rotate",
      ].join("\n"),
    );
    expect(recorded.code).not.toBe(0);
    expect(recorded.output).toContain(
      "instance main does not use CERTIFICATES=private-ca, so it has no site CA to rotate",
    );
    // A trust file of three CAs is never the site CA's.
    const three = await temporary();
    const authorities = [];
    for (const index of [1, 2, 3]) {
      const made = await withInstaller(
        [base(), stubs, "ensure_site_authority >/dev/null"].join("\n"),
      );
      authorities.push(
        await readFile(path.join(made.work, "etc", "main", "routing", "site-ca", "ca.crt"), "utf8"),
      );
      expect(index).toBeGreaterThan(0);
    }
    await writeFile(path.join(three, "ca.crt"), authorities.join(""));
    const judged = await execFileAsync("node", [
      checkScript,
      "--site",
      path.join(three, "ca.crt"),
      await endpoint(),
      "stored",
      three,
      ...HOSTS,
    ]).catch((error: { code?: number; stdout?: string }) => error);
    expect((judged as { code?: number }).code).toBe(2);
    expect((judged as { stdout?: string }).stdout).toBe(
      "failed the site CA's certificate could not be read\n",
    );
  });
});
