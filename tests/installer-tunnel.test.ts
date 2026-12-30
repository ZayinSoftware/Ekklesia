import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { FORMATS, parseRecord } from "../deploy/scripts/tunnel-state.mjs";

/**
 * PROXY=tunnel with TUNNEL=existing (ADR 0104 §7, §12; ADR 0109 §3, §7-§8; ADR 0113; slice S3a part 2b),
 * with Docker and the host stubbed: the answers and their refusals, the connector token's file checks,
 * what the installer writes (the journal, the routing listener, the Compose overlay), and the step
 * order. The gate, the guard and the watchdog are proved by tests/tunnel-exposure.test.ts, and the whole
 * installer by scripts/test-installer.sh.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const installerFile = path.join(repositoryRoot, "deploy", "ekklesia-install");
const execFileAsync = promisify(execFile);
const scratch: string[] = [];

afterAll(async () => {
  await Promise.all(scratch.map((directory) => rm(directory, { recursive: true, force: true })));
});

const INSTALLATION = "0f3c2a1b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const TOKEN = "eyJhIjoiZmFrZS1hY2NvdW50IiwidCI6ImZha2UtdHVubmVsIiwicyI6ImZha2Utc2VjcmV0In0=";

async function installer(): Promise<string> {
  return readFile(installerFile, "utf8");
}

/** Runs a script with the installer's functions loaded (its final `main "$@"` dropped), in $WORK. */
async function withInstaller(
  script: string,
): Promise<{ code: number; output: string; work: string }> {
  const work = await mkdtemp(path.join(tmpdir(), "ekklesia-tunnel-installer-"));
  scratch.push(work);
  const functions = path.join(work, "installer.sh");
  const lines = (await installer()).split("\n");
  while (lines.at(-1) === "") lines.pop();
  expect(lines.at(-1)).toBe('main "$@"');
  await writeFile(functions, `${lines.slice(0, -1).join("\n")}\n`);
  try {
    const { stdout, stderr } = await execFileAsync(
      "bash",
      ["-c", `source ${JSON.stringify(functions)}\nWORK=${JSON.stringify(work)}\n${script}`],
      { env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } },
    );
    return { code: 0, output: stdout + stderr, work };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return {
      code: failure.code ?? 1,
      output: (failure.stdout ?? "") + (failure.stderr ?? ""),
      work,
    };
  }
}

/** An installation with PROXY=tunnel, under $WORK, its tunnel subnet recorded. */
const setup = (origins: "same" | "split" = "same") =>
  [
    `checkout=${JSON.stringify(repositoryRoot)}; scripts_directory="$checkout/deploy/scripts"`,
    `instance=main; project=ekklesia-main; install_id=${INSTALLATION}; source_revision=rev; image_tag=ekklesia-main:development-0f3c2a1b`,
    'etc_root="$WORK/etc"; state_root="$WORK/state"; etc_directory="$etc_root/main"; state_directory="$state_root/main"',
    'mkdir -p "$etc_directory" "$state_directory"',
    "answers[PROXY]=tunnel; answers[TUNNEL]=existing; answers[PRIVATE]=no; answers[HOSTNAME]=ekklesia.example.org",
    `answers[STORAGE_HOSTNAME]=storage.example.org; answers[ORIGINS]=${origins}`,
    origins === "split" ? "answers[DASHBOARD_HOSTNAME]=dashboard.example.org" : "",
    `printf 'proxy=tunnel\\norigins=${origins}\\ndashboard-hostname=\\nprivate=no\\nhostnames=x\\ningress-subnet=10.249.221.0/24\\ntunnel=existing\\ntunnel-subnet=10.249.222.0/24\\n' >"$etc_directory/network"`,
    // As root: a file the stubbed stat shows as root's.
    `stat() { local out; out="$(command stat "$@")" || return; if [[ "$*" == *'%F|%u|'* ]]; then local k u r; IFS='|' read -r k u r <<<"$out"; printf '%s|%s|%s\\n' "$k" "\${FAKE_OWNER:-0}" "$r"; else printf '%s\\n' "$out"; fi; }`,
  ].join("\n");

describe("the connector token's file (ADR 0109 §3, ADR 0113 §2): opened once, checked through the descriptor", () => {
  const check = (prepare: string, file = '"$WORK/token"') =>
    withInstaller(
      [
        setup(),
        `printf '%s' ${JSON.stringify(TOKEN)} >"$WORK/token"; chmod 600 "$WORK/token"`,
        prepare,
        `with_credential_file ${file} TUNNEL_TOKEN_FILE check_connector_token && echo accepted`,
      ].join("\n"),
    );

  it("accepts a regular file of root's, mode 600 or stricter, with one link, named directly", async () => {
    for (const mode of ["600", "400"]) {
      const result = await check(`chmod ${mode} "$WORK/token"`);
      expect(result, mode).toMatchObject({ code: 0, output: "accepted\n" });
    }
  });

  it.each([
    ["a missing file", "", '"$WORK/missing"', "TUNNEL_TOKEN_FILE names no file."],
    [
      "a symbolic link",
      'ln -s "$WORK/token" "$WORK/link"',
      '"$WORK/link"',
      "its path is a symbolic link: name the file itself",
    ],
    ["a directory", 'mkdir "$WORK/directory"', '"$WORK/directory"', "it is not a regular file"],
    [
      "another user's file",
      "export FAKE_OWNER=1000",
      '"$WORK/token"',
      "it is not root's: it must be owned by root",
    ],
    [
      "a file others can read",
      'chmod 640 "$WORK/token"',
      '"$WORK/token"',
      "its mode is 640: it must be 600 or stricter",
    ],
    [
      "an executable file",
      'chmod 700 "$WORK/token"',
      '"$WORK/token"',
      "its mode is 700: it must be 600 or stricter",
    ],
    [
      "a file with two links",
      'ln "$WORK/token" "$WORK/second"',
      '"$WORK/token"',
      "it has 2 links: it must have exactly one",
    ],
  ])("refuses %s, with its own message", async (_what, prepare, file, message) => {
    const result = await check(prepare, file);
    expect(result.code).toBe(1);
    expect(result.output).toContain(message);
    expect(result.output).not.toContain(TOKEN.slice(0, 16));
  });

  it("refuses a path that names another file than the one opened", async () => {
    const result = await withInstaller(
      [
        setup(),
        `printf '%s' ${JSON.stringify(TOKEN)} >"$WORK/token"; printf 'x' >"$WORK/other"; chmod 600 "$WORK/token" "$WORK/other"`,
        'exec {fd}<"$WORK/token"',
        'check_credential_file "$fd" "$WORK/other" || echo refused',
      ].join("\n"),
    );
    expect(result.output).toBe("its path names another file than the one opened\nrefused\n");
  });

  it.each([
    ["an empty file", "", "the file is empty"],
    ["more than 1024 bytes", "A".repeat(1025), "larger than 1024 bytes"],
    ["two lines", `${TOKEN}\n${TOKEN}\n`, "not one line holding a connector token"],
    ["characters no token has", "token with spaces", "not one line holding a connector token"],
  ])("refuses %s as a connector token, never printing it", async (_what, content, message) => {
    const result = await withInstaller(
      [
        setup(),
        `printf '%s' ${JSON.stringify(content)} >"$WORK/token"; chmod 600 "$WORK/token"`,
        'with_credential_file "$WORK/token" TUNNEL_TOKEN_FILE check_connector_token',
      ].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(message);
    if (content.length > 0) expect(result.output).not.toContain(content.slice(0, 16));
  });

  it("never reads the content into the shell: only tools reading the descriptor see it", async () => {
    const code = await installer();
    const credential = code.slice(
      code.indexOf("# --- Credential files"),
      code.indexOf("# --- The journal, the clearance"),
    );
    // No command substitution, read or variable takes the content; tools read /proc/self/fd/<n>.
    expect(credential).not.toMatch(/\$\(\s*(cat|<)[^)]*\/proc\/self\/fd/u);
    expect(credential).not.toMatch(/read\b[^\n]*<\s*"\/proc\/self\/fd/u);
    expect(credential).not.toMatch(/\$\(<\s*"\$\{?answers/u);
    expect(credential).toMatch(/cmp -s -- "\/proc\/self\/fd\/\$\{fd\}"/u);
    // Nor is it an argument, the environment, or part of a record.
    expect(code).not.toMatch(/TUNNEL_TOKEN=/u);
    expect(code).not.toMatch(/--token\s+"?\$/u);
  });

  it("refuses an ordinary run's token that differs from the stored one, naming tunnel-provision, and accepts the same", async () => {
    const result = await withInstaller(
      [
        setup(),
        'mkdir -p "$etc_directory/tunnel/connector"',
        `printf '%s' ${JSON.stringify(TOKEN)} >"$etc_directory/tunnel/connector/token"`,
        `printf '%s' ${JSON.stringify(TOKEN)} >"$WORK/same"; printf '%s' ${JSON.stringify(`${TOKEN}x`)} >"$WORK/other"; chmod 600 "$WORK/same" "$WORK/other"`,
        'answers[TUNNEL_TOKEN_FILE]="$WORK/same"; resolve_tunnel_token && echo same-accepted',
        'answers[TUNNEL_TOKEN_FILE]="$WORK/other"; resolve_tunnel_token',
      ].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain("same-accepted\n");
    expect(result.output).toContain(
      "TUNNEL_TOKEN_FILE names another token than the one instance main was installed with. An install run never replaces it: replace it with ekklesia-install tunnel-provision",
    );
  });
});

describe("the networking answers of PROXY=tunnel (ADR 0104 §2, §6, §9; ADR 0113)", () => {
  const resolve = (answersScript: string, recorded = "") =>
    withInstaller(
      [
        `checkout=${JSON.stringify(repositoryRoot)}`,
        'instance=main; project=ekklesia-main; etc_root="$WORK/etc"; state_root="$WORK/state"; etc_directory="$etc_root/main"; state_directory="$state_root/main"',
        'mkdir -p "$etc_directory"',
        recorded ? `printf '%b\\n' ${JSON.stringify(recorded)} >"$etc_directory/network"` : "",
        "answers[HOSTNAME]=ekklesia.example.org; answers[STORAGE_HOSTNAME]=storage.example.org",
        // A tunnel is a public path, which only a development build opens (ADR 0160 §3).
        "composition_kind=development",
        `printf '%s' ${JSON.stringify(TOKEN)} >"$WORK/token"; chmod 600 "$WORK/token"`,
        // As root, with a local Docker daemon.
        `stat() { local out; out="$(command stat "$@")" || return; if [[ "$*" == *'%F|%u|'* ]]; then local k u r; IFS='|' read -r k u r <<<"$out"; printf '%s|0|%s\\n' "$k" "$r"; else printf '%s\\n' "$out"; fi; }`,
        'require_local_docker() { echo "local docker checked: $*"; }',
        answersScript,
        "resolve_network_answers && echo resolved",
      ].join("\n"),
    );
  const tunnel =
    'answers[PROXY]=tunnel; answers[TUNNEL]=existing; answers[PRIVATE]=no; answers[TUNNEL_TOKEN_FILE]="$WORK/token"; answers[PUBLIC_HOSTNAMES]="storage.example.org ekklesia.example.org"';

  it("accepts an existing tunnel, public, with exactly its host names and a token file", async () => {
    const result = await resolve(tunnel);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toBe("local docker checked: PROXY=tunnel 0\nresolved\n");
  });

  it.each([
    [
      "private mode",
      `${tunnel}; answers[PRIVATE]=yes`,
      "PROXY=tunnel makes the installation public through Cloudflare, so it cannot be PRIVATE=yes (ADR 0104 §9).",
    ],
    [
      "a connector token file for a managed tunnel, whose token comes from Cloudflare's API",
      `${tunnel}; answers[TUNNEL]=managed`,
      "TUNNEL_TOKEN_FILE is only for TUNNEL=existing: a managed tunnel's connector token comes from Cloudflare's API.",
    ],
    [
      "a tunnel kind it does not know",
      `${tunnel}; answers[TUNNEL]=quick`,
      "TUNNEL must be existing",
    ],
    [
      "no PUBLIC_HOSTNAMES",
      `${tunnel}; unset 'answers[PUBLIC_HOSTNAMES]'`,
      "PROXY=tunnel with PRIVATE=no makes the installation public. Authorize that by setting PUBLIC_HOSTNAMES",
    ],
    [
      "PUBLIC_HOSTNAMES naming fewer host names",
      `${tunnel}; answers[PUBLIC_HOSTNAMES]=ekklesia.example.org`,
      "PUBLIC_HOSTNAMES must name exactly this installation's host names",
    ],
    [
      "PUBLIC_HOSTNAMES naming more host names",
      `${tunnel}; answers[PUBLIC_HOSTNAMES]="ekklesia.example.org storage.example.org other.example.org"`,
      "PUBLIC_HOSTNAMES must name exactly this installation's host names",
    ],
    [
      "no token file at the first install",
      `${tunnel}; unset 'answers[TUNNEL_TOKEN_FILE]'`,
      "TUNNEL_TOKEN_FILE is required: the path of a file, root's and mode 600",
    ],
    [
      "a proxy group",
      `${tunnel}; answers[PROXY_GROUP]=www-data`,
      "PROXY_GROUP is only for PROXY=other.",
    ],
    [
      "a proxy CA",
      `${tunnel}; answers[PROXY_CA_FILE]=/etc/ssl/proxy.crt`,
      "PROXY_CA_FILE is only for PROXY=existing.",
    ],
    [
      "TUNNEL for another path",
      "answers[PROXY]=existing; answers[TUNNEL]=existing",
      "TUNNEL is only for PROXY=tunnel.",
    ],
    [
      "a token file for another path",
      'answers[PROXY]=none; answers[TUNNEL_TOKEN_FILE]="$WORK/token"',
      "TUNNEL_TOKEN_FILE is only for PROXY=tunnel.",
    ],
  ])("refuses %s before anything is made", async (_what, script, message) => {
    const result = await resolve(script);
    expect(result.code).toBe(1);
    expect(result.output).toContain(message);
    expect(result.output).not.toContain("resolved");
  });

  it("keeps the recorded TUNNEL: an omitted one is the recorded one, and a changed one is refused", async () => {
    const recorded =
      "proxy=tunnel\norigins=same\ndashboard-hostname=\nprivate=no\nhostnames=ekklesia.example.org storage.example.org\ningress-subnet=10.249.221.0/24\ntunnel=existing\ntunnel-subnet=10.249.222.0/24";
    const omitted = await resolve(
      `${tunnel}; unset 'answers[TUNNEL]'; unset 'answers[TUNNEL_TOKEN_FILE]'; mkdir -p "$etc_directory/tunnel/connector"; : >"$etc_directory/tunnel/connector/token"`,
      recorded,
    );
    expect(omitted.code, omitted.output).toBe(0);
    const changed = await resolve(
      `${tunnel}; answers[TUNNEL]=managed`,
      recorded.replace("tunnel=existing", "tunnel=managed"),
    );
    expect(changed.code).toBe(1);
    const differs = await resolve(
      `${tunnel}; answers[TUNNEL]=existing`,
      recorded.replace("tunnel=existing", "tunnel=managed"),
    );
    expect(differs.code).toBe(1);
    expect(differs.output).toContain(
      "TUNNEL differs from what instance main was installed with (managed); an install run never changes how it is reached.",
    );
  });

  it("records the tunnel and its subnet only for PROXY=tunnel", async () => {
    const result = await withInstaller(
      [
        setup(),
        "installation_hostnames() { printf '%s\\n' ekklesia.example.org storage.example.org; }",
        "write_if_changed() { printf '%s\\n---\\n' \"$4\"; }",
        "write_network 10.249.221.0/24 10.249.222.0/24",
        "answers[PROXY]=existing; write_network 10.249.221.0/24",
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    const [tunnelFile, existingFile] = result.output.split("\n---\n");
    expect(tunnelFile).toContain("\ntunnel=existing\ntunnel-subnet=10.249.222.0/24");
    expect(existingFile).not.toContain("tunnel");
  });
});

describe("what PROXY=tunnel writes (ADR 0113 §5)", () => {
  it("writes the journal in exactly the format the guard reads, and refuses a damaged one", async () => {
    const result = await withInstaller(
      [
        setup(),
        'ensure_tunnel_directories() { mkdir -p "$(tunnel_directory)/state" "$(tunnel_directory)/connector" "$(tunnel_directory)/gate"; }',
        'write_file() { cat >"$1"; }',
        "ensure_tunnel_directories",
        `write_journal 1 closed - - "sha256:${"a".repeat(64)} none 1234"`,
        'cat "$(tunnel_journal)"',
        "tunnel_journal_valid && echo valid",
        'sed -i "s/^generation=1$/generation=01/" "$(tunnel_journal)"; tunnel_journal_valid || echo damaged',
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    const journal = result.output.slice(0, result.output.indexOf("valid\n"));
    expect(parseRecord(FORMATS.journal, journal)).toEqual({
      kind: "existing",
      installation: INSTALLATION,
      generation: "1",
      "binding-machine": `sha256:${"a".repeat(64)}`,
      "binding-hardware": "none",
      "binding-state": "1234",
      exposure: "closed",
      "cleared-at": "-",
      "fenced-at": "-",
    });
    expect(result.output).toContain("valid\ndamaged\n");
  });

  it("binds to this host's machine id, hardware where readable, and the state directory, as the guard computes them", async () => {
    const result = await withInstaller(
      [
        setup(),
        'printf "  0123456789abcdef0123456789abcdef  \\nsecond\\n" >"$WORK/machine-id"',
        'identifier_digest "$WORK/machine-id"',
      ].join("\n"),
    );
    const { identifierDigest } = await import("../deploy/scripts/tunnel-guard.mjs");
    expect(result.output.trim()).toBe(
      identifierDigest("  0123456789abcdef0123456789abcdef  \nsecond\n"),
    );
  });

  it("serves every site on the tunnel listener alone, HTTP/1.1 and HTTP/2, trusting a client address only from the gate", async () => {
    for (const origins of ["same", "split"] as const) {
      const result = await withInstaller(
        `${setup(origins)}\nhost_identity() { echo sha256:this-server; }\nrouting_caddyfile_content`,
      );
      expect(result.code, result.output).toBe(0);
      const config = result.output;
      const sites = [...config.matchAll(/^(\S+) \{$/gmu)].map((match) => match[1]);
      const expected =
        origins === "split"
          ? ["dashboard.example.org", "ekklesia.example.org", "storage.example.org"]
          : ["ekklesia.example.org", "storage.example.org"];
      expect(sites).toEqual([
        "http://127.0.0.1:2020",
        "(ekklesia_forwarding)",
        ...expected.map((site) => `https://${site}:8443`),
      ]);
      for (const site of expected) {
        expect(config).toContain(
          `https://${site}:8443 {\n\tbind 10.249.222.62\n\ttls /etc/caddy/routing/routing.crt /etc/caddy/routing/routing.key\n\theader Ekklesia-Server ${config.match(/Ekklesia-Server ([0-9a-f]{32})\n/u)?.[1]}\n`,
        );
      }
      expect(config).toContain("\t\ttrusted_proxies static 10.249.222.61/32\n");
      expect(config).toContain(
        "\t\tclient_ip_headers CF-Connecting-IP\n\t\ttrusted_proxies_strict\n",
      );
      expect(config).toContain("\t\tprotocols h1 h2\n");
      expect(config).not.toContain("unix/");
      expect(config).not.toContain("trusted_proxies_unix");
      expect(config).not.toContain("acme");
      expect(config).toContain("\tauto_https off\n");
      expect(config).toContain("header_up X-Forwarded-For {client_ip}");
      expect(config).toContain("header_up -CF-Connecting-IP");
    }
  });

  it("puts the gate between the connector and the routing service, each hardened, and the token only where it must be", async () => {
    const result = await withInstaller(
      [
        setup(),
        "tunnel_scripts_digest() { echo sha256:scripts; }",
        "routing_digest() { echo sha256:routing; }",
        "tunnel_content",
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    const overlay = parse(result.output) as {
      services: Record<string, Record<string, unknown>>;
      networks: Record<string, Record<string, unknown>>;
      volumes: Record<string, Record<string, unknown>>;
    };
    const { services, networks, volumes } = overlay;
    const attached = (service: string) =>
      Object.keys((services[service]?.networks ?? {}) as object).sort();
    expect(attached("routing")).toEqual(["ingress", "tunnel-origin"]);
    expect(attached("tunnel-gate")).toEqual(["tunnel", "tunnel-origin"]);
    expect(attached("tunnel")).toEqual(["tunnel", "tunnel-egress"]);
    expect(services["tunnel-guard"]?.network_mode).toBe("none");
    expect(networks["tunnel-origin"]?.internal).toBe(true);
    expect(networks.tunnel?.internal).toBe(true);
    expect(networks["tunnel-egress"]?.internal).toBeUndefined();
    // Fixed addresses outside the range Docker hands out.
    expect(JSON.stringify(networks)).toContain(
      '"subnet":"10.249.222.0/26","ip_range":"10.249.222.0/27"',
    );
    // Every tunnel service hardened and bounded.
    for (const name of ["routing", "tunnel-gate", "tunnel-guard", "tunnel"]) {
      const service = services[name] ?? {};
      expect(service.read_only, name).toBe(true);
      expect(service.cap_drop, name).toEqual(["ALL"]);
      expect(service.security_opt, name).toEqual(["no-new-privileges:true"]);
      expect(service.pids_limit, name).toBeGreaterThan(0);
      expect(JSON.stringify(service.deploy), name).toMatch(
        new RegExp(
          `"cpus":"[0-9.]+","memory":"[0-9]+M","pids":${String(service.pids_limit)}\\}`,
          "u",
        ),
      );
      expect(service.restart, name).toBe("unless-stopped");
      expect(JSON.stringify(service.labels), name).toContain(INSTALLATION);
      expect(service.ports, name).toBeUndefined();
    }
    expect(services["tunnel-guard"]?.cap_add).toEqual(["CHOWN"]);
    expect(services["tunnel-gate"]?.cap_add).toBeUndefined();
    // The gate's init is the watchdog; its health check only reports.
    expect(((services["tunnel-gate"]?.entrypoint ?? []) as string[]).slice(0, 4)).toEqual([
      "sh",
      "/opt/ekklesia-tunnel/lease-enforcer.sh",
      "/run/ekklesia-gate/heartbeat",
      "200",
    ]);
    // The connector: the pinned image, the token from the file alone, metrics on its own address.
    const connector = services.tunnel ?? {};
    expect(connector.image).toMatch(/^cloudflare\/cloudflared:[^@\s]+@sha256:[0-9a-f]{64}$/u);
    expect(connector.command).toEqual([
      "tunnel",
      "--metrics",
      "10.249.222.125:20241",
      "run",
      "--token-file",
      "/run/ekklesia-tunnel/token",
    ]);
    expect(connector.environment).toBeUndefined();
    expect(connector.env_file).toBeUndefined();
    expect(result.output).not.toMatch(/TUNNEL_[A-Z_]*:/u);
    expect(result.output).not.toMatch(/noTLSVerify|no-tls-verify/iu);
    expect(connector.volumes).toContain("tunnel-token:/run/ekklesia-tunnel:ro");
    // The stored token's directory reaches the guard alone; the gate gets state/ and gate/ only.
    const mounts = (service: string) => JSON.stringify(services[service]?.volumes ?? []);
    for (const name of ["tunnel-gate", "tunnel", "routing"]) {
      expect(mounts(name), name).not.toMatch(/\/etc\/main\/tunnel"|\/tunnel\/connector/u);
    }
    expect(mounts("tunnel-guard")).toMatch(
      /\/etc\/main\/tunnel","target":"\/run\/ekklesia-tunnel\/etc","read_only":true/u,
    );
    expect(mounts("tunnel-gate")).toMatch(
      /\/etc\/main\/tunnel\/state","target":"\/run\/ekklesia-tunnel\/state","read_only":true/u,
    );
    expect(mounts("tunnel-gate")).toMatch(
      /\/etc\/main\/tunnel\/gate","target":"\/run\/ekklesia-tunnel\/gate","read_only":true/u,
    );
    expect(mounts("tunnel-gate")).toContain("tunnel-lease:/run/ekklesia-tunnel/lease:ro");
    // Memory only, and the token's copy reachable by others only by name.
    expect(volumes["tunnel-token"]?.driver_opts).toEqual({
      type: "tmpfs",
      device: "tmpfs",
      o: "size=64k,mode=0711",
    });
    expect(volumes["tunnel-lease"]?.driver_opts).toMatchObject({ type: "tmpfs" });
    // Every network and volume carries the installation's labels as a mapping, and nothing beside its
    // own keys: Compose refuses labels written at the network's own level.
    const installationLabels = {
      "org.ekklesia.install.id": INSTALLATION,
      "org.ekklesia.install.instance": "main",
    };
    expect(Object.keys(networks).sort()).toEqual([
      "ingress",
      "tunnel",
      "tunnel-egress",
      "tunnel-origin",
    ]);
    for (const [name, network] of Object.entries(networks)) {
      expect(network.labels, name).toEqual(installationLabels);
      expect(
        Object.keys(network).every((key) => ["internal", "ipam", "labels"].includes(key)),
        name,
      ).toBe(true);
    }
    for (const [name, volume] of Object.entries(volumes)) {
      expect(volume.labels, name).toEqual(installationLabels);
      expect(Object.keys(volume).sort(), name).toEqual(["driver", "driver_opts", "labels"]);
    }
  });

  it("issues the routing certificate for tunnel as for other, and every path's tls inputs name the renewal script", async () => {
    const result = await withInstaller(
      [
        setup(),
        'file_digest() { echo "digest-of-${1##*/}"; }',
        "digest_of() { cat; }",
        "inputs_tls",
        "echo ---",
        "answers[PROXY]=none; inputs_tls",
        "echo ---",
        "answers[PROXY]=tunnel; inputs_tunnel; echo; inputs_publish; echo",
        "answers[PROXY]=other; inputs_tunnel; echo; inputs_publish; echo",
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    const [tunnelTls, noneTls, steps] = result.output.split("---\n");
    expect(tunnelTls).toBe(
      "digest-of-init-tls.sh\ndigest-of-server-certificate.sh\nekklesia.example.org\nstorage.example.org\n",
    );
    // ADR 0112 §8: every path's tls step now renews through server-certificate.sh, so it acts once on
    // an installation made before (renewing nothing that is not due; tests/installer-certificates.test.ts).
    expect(noneTls).toBe("digest-of-init-tls.sh\ndigest-of-server-certificate.sh\n");
    expect(steps).toContain("tunnel existing 10.249.222.0/24\n");
    expect(steps).toContain("tunnel none\npublish none\n");
  });
});

describe("the steps (ADR 0109 §12, ADR 0113 §1)", () => {
  it("publishes last, after Doctor and the owner, and skips it with the owner pending or the tunnel closed", async () => {
    const code = await installer();
    const steps =
      /readonly STEPS=\(([^)]*)\)/u.exec(code)?.[1]?.split(/\s+/u).filter(Boolean) ?? [];
    const services = steps.indexOf("services");
    expect(steps.slice(services, services + 3)).toEqual(["services", "ingress", "tunnel"]);
    // The backups' steps come between the tunnel and Doctor (ADR 0102 §11); publish is still last.
    expect(steps.indexOf("tunnel")).toBeLessThan(steps.indexOf("doctor"));
    expect(steps.indexOf("doctor")).toBeLessThan(steps.indexOf("owner"));
    expect(steps.at(-1)).toBe("publish");
    const install = code.slice(code.indexOf("command_install() {"));
    expect(install.indexOf("tunnel_preflight")).toBeLessThan(
      install.indexOf('for step in "${STEPS[@]}"'),
    );
    // A compromise recovery's takeover publishes nothing without its new backups (S12-5b) first.
    expect(install).toMatch(
      /publish\)\n\s+refuse_compromise_unwhole "Nothing is published"\n\s+if \(\(owner_pending\)\); then\n\s+skip_step "\$step" "not yet: nothing is published before the initial owner exists"\n\s+elif \[\[ -n "\$tunnel_closed" \]\]; then/u,
    );
    // The clearance is written in one place, called only by publish and tunnel-provision (C1's, and a
    // managed tunnel's), and, for a managed tunnel alone, whose routes at Cloudflare stay closed until
    // publish, by its tunnel step (ADR 0109 §6 step 4).
    const callers = [...code.matchAll(/^\s+write_clearance$/gmu)];
    expect(callers).toHaveLength(4);
    const publish = code.slice(code.indexOf("act_publish() {"), code.indexOf("verify_publish() {"));
    expect(publish).toContain("write_clearance");
    expect(publish).toContain("! fence_present");
    const tunnel = code.slice(code.indexOf("act_tunnel() {"), code.indexOf("verify_tunnel() {"));
    expect(tunnel).toMatch(
      /elif \[\[ -z "\$tunnel_closed" \]\]; then\n(\s+#.*\n)*\s+if managed_path_open; then\n(.*\n){1,3}\s+else\n\s+write_clearance\n/u,
    );
    expect(tunnel.indexOf("if ! managed_tunnel; then")).toBeLessThan(
      tunnel.indexOf("write_clearance"),
    );
    const provision = code.slice(
      code.indexOf("command_tunnel_provision() {"),
      code.indexOf("\n}\n", code.indexOf("command_tunnel_provision() {")),
    );
    const conditions = code.slice(code.indexOf("require_publication_conditions() {"));
    expect(conditions.indexOf("doctor.js --require")).toBeGreaterThan(0);
    expect(conditions.indexOf("doctor.js --require")).toBeLessThan(
      conditions.indexOf("owner-bootstrap"),
    );
    // In order: closed, a new generation, the token, verified, Doctor and the owner, the clearance, the fence last.
    const order = [
      "close_tunnel",
      'write_journal "$generation" closed',
      "store_tunnel_token",
      "stored_token_is",
      "check_tunnel_listener",
      "require_publication_conditions",
      "write_clearance",
      'rm -f -- "$(tunnel_state_directory)/fence"',
    ].map((marker) => provision.indexOf(marker));
    expect(order.every((index) => index > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // A managed tunnel's, in the same order, with everything earlier taken down at Cloudflare first.
    const managed = code.slice(
      code.indexOf("reprovision_managed_tunnel() {"),
      code.indexOf("\n}\n", code.indexOf("reprovision_managed_tunnel() {")),
    );
    const managedOrder = [
      "confirm_managed",
      "close_tunnel",
      "take_down_managed",
      'write_journal "$generation" closed',
      '"$CLOUDFLARE_TOKEN_ANSWER" provision_managed_tunnel',
      "check_tunnel_listener",
      "require_publication_conditions",
      "write_clearance",
      'rm -f -- "$(tunnel_state_directory)/fence"',
      "open_tunnel_path",
    ].map((marker) => managed.indexOf(marker));
    expect(managedOrder.every((index) => index > 0)).toBe(true);
    expect([...managedOrder].sort((a, b) => a - b)).toEqual(managedOrder);
    // Nothing but tunnel-provision removes a fence: C1's, and a managed tunnel's. And a cancelled move
    // the one it made (ADR 0136 §5, tests/installer-move.test.ts).
    const fences = [...code.matchAll(/rm -f -- "\$\(tunnel_state_directory\)\/fence"/gu)];
    expect(fences).toHaveLength(3);
    expect(code.slice(code.indexOf("\nmove_lift_tunnel_fence() {")).split("\n}\n")[0]).toContain(
      'rm -f -- "$(tunnel_state_directory)/fence"',
    );
    expect(provision).toContain('rm -f -- "$(tunnel_state_directory)/fence"');
    expect(managed).toContain('rm -f -- "$(tunnel_state_directory)/fence"');
  });

  it("closes first in discard and tunnel-remove, and never contacts Cloudflare", async () => {
    const code = await installer();
    const discard = code.slice(code.indexOf("command_discard() {"));
    expect(discard.indexOf("close_tunnel")).toBeGreaterThan(0);
    expect(discard.indexOf("close_tunnel")).toBeLessThan(
      discard.indexOf("discard_remove_resources"),
    );
    const remove = code.slice(
      code.indexOf("command_tunnel_remove() {"),
      code.indexOf("command_tunnel_provision() {"),
    );
    expect(remove.indexOf("confirm_instance")).toBeLessThan(remove.indexOf("Removing instance"));
    expect(remove.indexOf("close_tunnel", remove.indexOf("Removing instance"))).toBeLessThan(
      remove.indexOf('rm -f -- "$(tunnel_token_file)"'),
    );
    expect(code).not.toMatch(/api\.cloudflare\.com|cloudflared tunnel (delete|cleanup|route)/u);
    // The closing order of ADR 0109 §8 step 1.
    const close = code.slice(
      code.indexOf("close_tunnel() {"),
      code.indexOf("say_cloudflare_untouched() {"),
    );
    const steps = [
      "fault_point tunnel-close start",
      'write_file "$state/fence"',
      "fault_point tunnel-close fenced",
      "fault_point tunnel-close cleared",
      "fault_point tunnel-close closing",
      "fault_point tunnel-close stopped",
      "refuses",
      "lease_counter",
    ].map((marker) => close.indexOf(marker));
    expect(steps.every((index) => index > 0)).toBe(true);
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
  });

  it("is a no-op for every other path: its verify passes and it changes nothing", async () => {
    for (const proxy of ["none", "existing", "other"]) {
      const result = await withInstaller(
        [
          setup(),
          `answers[PROXY]=${proxy}`,
          'docker() { echo unexpected docker "$@"; return 1; }',
          "act_tunnel && verify_tunnel && act_publish && verify_publish && echo unchanged",
        ].join("\n"),
      );
      expect(result, proxy).toMatchObject({ code: 0, output: "unchanged\n" });
    }
  });
});

describe("the manual reference overlay (ADR 0113 §7)", () => {
  it("reads the token from a file alone, never from the environment", async () => {
    const overlay = await readFile(
      path.join(repositoryRoot, "deploy", "compose.tunnel.yaml"),
      "utf8",
    );
    const parsed = parse(overlay) as { services: { tunnel: Record<string, unknown> } };
    const tunnel = parsed.services.tunnel;
    expect(tunnel.env_file).toBeUndefined();
    expect(tunnel.environment).toBeUndefined();
    expect(tunnel.command).toEqual(expect.arrayContaining(["--token-file"]));
    expect(overlay).not.toMatch(/^\s+(-\s+)?TUNNEL_TOKEN/mu);
    expect(overlay).not.toMatch(/noTLSVerify/iu);
  });
});
