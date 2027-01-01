import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/**
 * Structural guarantees of the reference deployment (ADR 0044), checked on the files themselves so
 * an edit cannot quietly weaken them. `scripts/smoke-deploy.sh` proves the same configuration
 * actually runs; this proves it still says what the documentation promises.
 */

interface ComposeService {
  build?: unknown;
  cap_add?: string[];
  cap_drop?: string[];
  command?: string[];
  entrypoint?: string[];
  env_file?: (string | { path: string; required?: boolean })[];
  environment?: Record<string, string>;
  healthcheck?: { disable?: boolean; test?: string[] };
  image?: string;
  init?: boolean;
  network_mode?: string;
  networks?: Record<string, { ipv4_address?: string } | null>;
  ports?: string[];
  profiles?: string[];
  read_only?: boolean;
  security_opt?: string[];
  tmpfs?: string[];
  volumes?: (string | ComposeVolume)[];
}

interface ComposeVolume {
  bind?: { create_host_path?: boolean };
  read_only?: boolean;
  source?: string;
  target?: string;
  type?: string;
}

interface ComposeDocument {
  networks?: Record<
    string,
    { internal?: boolean; ipam?: { config?: { subnet?: string; ip_range?: string }[] } }
  >;
  services?: Record<string, ComposeService>;
}

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const deployDirectory = path.join(repositoryRoot, "deploy");

async function compose(file: string): Promise<ComposeDocument> {
  // `merge: true` resolves the base file's `<<:` hardening anchors exactly as Compose does.
  return parse(await readFile(path.join(deployDirectory, file), "utf8"), {
    merge: true,
  }) as ComposeDocument;
}

async function text(file: string): Promise<string> {
  return readFile(path.join(deployDirectory, file), "utf8");
}

function envAssignments(source: string): Map<string, string> {
  const assignments = new Map<string, string>();
  for (const line of source.split("\n")) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/u.exec(line);
    if (match?.[1]) {
      assignments.set(match[1], match[2] ?? "");
    }
  }
  return assignments;
}

const DIGEST_PINNED = /^[^\s:@]+(?::[^\s@]+)?@sha256:[0-9a-f]{64}$/u;

describe("reference deployment compose files", () => {
  it("keeps PostgreSQL on its internal network only, and publishes no port from the base", async () => {
    const base = await compose("compose.yaml");
    const services = base.services ?? {};

    expect(Object.keys(services).sort()).toEqual([
      "api",
      "audit",
      "migrate",
      "migrations",
      "object-storage",
      "postgres",
      "provision",
    ]);
    expect(Object.keys(services.postgres?.networks ?? {})).toEqual(["data"]);
    expect(base.networks?.data?.internal).toBe(true);
    expect(base.networks?.storage?.internal).toBe(true);
    for (const [name, service] of Object.entries(services)) {
      expect(service.ports, name).toBeUndefined();
    }

    for (const overlay of ["compose.proxy.yaml", "compose.tunnel.yaml"]) {
      const document = await compose(overlay);
      expect(document.services?.postgres, overlay).toBeUndefined();
    }
  });

  it("pins every third-party image by digest and runs the API only from EKKLESIA_IMAGE", async () => {
    const documents = await Promise.all(
      ["compose.yaml", "compose.proxy.yaml", "compose.tunnel.yaml"].map(compose),
    );
    for (const document of documents) {
      for (const [name, service] of Object.entries(document.services ?? {})) {
        expect(service.build, name).toBeUndefined();
        if (service.image === undefined) {
          continue;
        }
        if (["api", "audit", "migrate", "migrations", "provision"].includes(name)) {
          expect(service.image, name).toMatch(/^\$\{EKKLESIA_IMAGE:\?/u);
        } else {
          expect(service.image, name).toMatch(DIGEST_PINNED);
        }
      }
    }
  });

  it("keeps each database credential with the services that use it, and none in the API (ADR 0084)", async () => {
    const services = (await compose("compose.yaml")).services ?? {};
    const fileName = (file: string | { path: string }) =>
      (typeof file === "string" ? file : file.path).replace(/^.*\//u, "");
    const envFiles = (name: string) => (services[name]?.env_file ?? []).map(fileName);
    // The runtime role, and the secret of modules' logins (ADR 0153): what the API and the operator
    // commands (which load module code) hold.
    expect(envFiles("api")).toEqual(["ekklesia.env", "module-database.env"]);
    expect(envFiles("migrate")).toEqual(["ekklesia.env", "module-database.env"]);
    // The owner role: migrations only, with nothing else from ekklesia.env.
    expect(envFiles("migrations")).toEqual(["migrations.env"]);
    // Provisioning needs the roles' passwords, and has no network to use them on. audit.env comes
    // first, so ekklesia.env's DATABASE_URL always wins over an earlier audit.env's.
    expect(envFiles("provision")).toEqual([
      "audit.env",
      "ekklesia.env",
      "migrations.env",
      "module-database.env",
      "backup.env",
    ]);
    // Optional files: an installation made before the backup role has no backup.env (ADR 0102 §6), and
    // one that uses one database role for everything has no secret for modules' logins (ADR 0084 §7).
    for (const [name, optional] of [
      ["api", ["module-database.env"]],
      ["migrate", ["module-database.env"]],
      ["provision", ["module-database.env", "backup.env"]],
    ] as const) {
      expect(
        (services[name]?.env_file ?? [])
          .filter((file) => typeof file !== "string" && file.required === false)
          .map(fileName),
        name,
      ).toEqual(optional);
    }
    expect(services.provision?.network_mode).toBe("none");
    expect(services.provision?.networks).toBeUndefined();
    // The bootstrap superuser reaches PostgreSQL alone.
    expect(envFiles("postgres")).toEqual(["postgres.env"]);
    // The audit worker holds the sealer role's connection and nothing else (ADR 0084 §6 and P4).
    expect(envFiles("audit")).toEqual(["audit.env"]);
    for (const [name, service] of Object.entries(services)) {
      const files = (service.env_file ?? []).map(fileName);
      // The backup credential: provisioning's to hash, and no running service's in this slice.
      if (name !== "provision") expect(files, name).not.toContain("backup.env");
      if (name !== "postgres") expect(files, name).not.toContain("postgres.env");
      // The secret of modules' logins: those that sign in as them, and provisioning's to derive from.
      if (!["api", "migrate", "provision"].includes(name)) {
        expect(files, name).not.toContain("module-database.env");
      }
      if (name !== "migrations" && name !== "provision") {
        expect(files, name).not.toContain("migrations.env");
      }
      // The sealer credential: the audit worker's, and provisioning's to hash.
      if (name !== "audit" && name !== "provision") {
        expect(files, name).not.toContain("audit.env");
      }
      // The audit worker never receives the runtime role's file.
      if (name === "audit") {
        expect(files, name).not.toContain("ekklesia.env");
      }
      expect(JSON.stringify(service.environment ?? {}), name).not.toMatch(
        /EKKLESIA_MIGRATION_DATABASE_URL|EKKLESIA_SEALER_DATABASE_URL|EKKLESIA_BACKUP_DATABASE_URL|EKKLESIA_MODULE_DATABASE_SECRET|POSTGRES_PASSWORD|DATABASE_URL/u,
      );
    }
    // Migrations reach the database and nothing else: no storage, no egress.
    expect(Object.keys(services.migrations?.networks ?? {})).toEqual(["data"]);
    for (const name of ["migrations", "provision"]) {
      expect(services[name]?.profiles, name).toEqual(["ops"]);
      expect(services[name]?.healthcheck?.disable, name).toBe(true);
    }
    expect(services.migrations?.command).toEqual(["node", "core/dist/cli/plan-migrations.js"]);
    expect(services.provision?.command).toEqual(["node", "core/dist/cli/provision-database.js"]);
    // The proxy and tunnel overlays add nothing to either.
    for (const overlay of ["compose.proxy.yaml", "compose.tunnel.yaml"]) {
      const document = await compose(overlay);
      expect(document.services?.migrations, overlay).toBeUndefined();
      expect(document.services?.provision, overlay).toBeUndefined();
    }
  });

  it("hardens api and migrate, keeps migrate operator-only, and never lets it apply by default", async () => {
    const services = (await compose("compose.yaml")).services ?? {};
    for (const name of ["api", "migrate"]) {
      const service = services[name];
      expect(service?.init, name).toBe(true);
      expect(service?.read_only, name).toBe(true);
      expect(service?.tmpfs, name).toEqual(["/tmp"]);
      expect(service?.cap_drop, name).toEqual(["ALL"]);
      expect(service?.security_opt, name).toContain("no-new-privileges:true");
      expect(service?.environment?.NODE_EXTRA_CA_CERTS, name).toBe("/run/ekklesia/tls/ca.crt");
    }
    for (const name of ["migrations", "provision"]) {
      const service = services[name];
      expect(service?.init, name).toBe(true);
      expect(service?.read_only, name).toBe(true);
      expect(service?.cap_drop, name).toEqual(["ALL"]);
      expect(service?.security_opt, name).toContain("no-new-privileges:true");
    }
    const migrate = services.migrate;
    expect(migrate?.profiles).toEqual(["ops"]);
    expect(migrate?.healthcheck?.disable).toBe(true);
    expect(migrate?.command).toEqual(["node", "core/dist/cli/plan-migrations.js"]);
    expect(JSON.stringify(services)).not.toContain("apply-migrations");
  });

  it("runs a SeaweedFS that idles after a failed scan and after a restart, and reports nothing to its project (#45)", async () => {
    const services = (await compose("compose.yaml")).services ?? {};
    const image = services["object-storage"]?.image ?? "";
    // Before 4.45, one failed maintenance scan left SeaweedFS scanning once a second, a core busy
    // for as long as it ran (seaweedfs#10887). Before 4.53, every restart left its master checking
    // raft quorum every millisecond (seaweedfs#12463). Pinned by digest, as every image here is.
    const pinned = /^chrislusf\/seaweedfs:4\.([0-9]+)@sha256:[0-9a-f]{64}$/u.exec(image);
    expect(pinned, image).not.toBeNull();
    expect(Number(pinned?.[1])).toBeGreaterThanOrEqual(53);
    // From 4.45 it reports cluster statistics unless told not to.
    expect(services["object-storage"]?.command).toContain("-master.telemetry=false");
  });

  it("serves PostgreSQL and object storage over TLS from the installation-private CA", async () => {
    const services = (await compose("compose.yaml")).services ?? {};
    expect(services.postgres?.command).toEqual(
      expect.arrayContaining([
        "ssl=on",
        "ssl_min_protocol_version=TLSv1.3",
        "hba_file=/etc/ekklesia/pg_hba.conf",
      ]),
    );
    expect(services["object-storage"]?.command).toEqual(
      expect.arrayContaining(["-master.volumeSizeLimitMB=32", "-s3.port.https=8443"]),
    );

    const hba = (await text("postgres/pg_hba.conf"))
      .split("\n")
      .filter((line) => line.trim() !== "" && !line.trim().startsWith("#"))
      .map((line) => line.trim().split(/\s+/u));
    expect(hba).toEqual([
      ["local", "all", "all", "trust"],
      ["hostssl", "all", "all", "all", "scram-sha-256"],
      ["hostnossl", "all", "all", "all", "reject"],
    ]);
  });

  it("makes the proxy the API's only trusted peer, at a fixed address outside the dynamic range", async () => {
    const proxyOverlay = await compose("compose.proxy.yaml");
    const proxy = proxyOverlay.services?.proxy;
    const proxyAddress = proxy?.networks?.edge?.ipv4_address;
    expect(proxyAddress).toBe("${EKKLESIA_PROXY_ADDRESS:-10.249.250.254}");
    expect(proxyOverlay.services?.api?.environment).toEqual({
      EKKLESIA_CLIENT_ADDRESS_HEADER: "x-forwarded-for",
      EKKLESIA_CLIENT_ADDRESS_MODE: "trusted-proxy",
      EKKLESIA_CLIENT_ADDRESS_TRUSTED_PROXIES: `${proxyAddress}/32`,
    });
    // Doctor runs as `migrate`. Given anything else, it validates a configuration the API is not
    // running, and reports "Direct" for an installation that trusts its proxy.
    expect(proxyOverlay.services?.migrate?.environment).toEqual(
      proxyOverlay.services?.api?.environment,
    );
    expect(proxyOverlay.networks?.edge?.ipam?.config).toEqual([
      {
        ip_range: "${EKKLESIA_EDGE_DYNAMIC_RANGE:-10.249.250.0/25}",
        subnet: "${EKKLESIA_EDGE_SUBNET:-10.249.250.0/24}",
      },
    ]);
    expect(proxy?.cap_drop).toEqual(["ALL"]);
    expect(proxy?.cap_add).toEqual(["NET_BIND_SERVICE"]);

    const tunnel = (await compose("compose.tunnel.yaml")).services?.tunnel;
    expect(tunnel?.networks?.edge?.ipv4_address).toBe("${EKKLESIA_TUNNEL_ADDRESS:-10.249.250.253}");
    // The token from a file alone, through its directory, never the environment (ADR 0113 §7).
    expect(tunnel?.env_file).toBeUndefined();
    expect(tunnel?.environment).toBeUndefined();
    expect(tunnel?.command).toEqual([
      "tunnel",
      "--metrics",
      "127.0.0.1:20241",
      "run",
      "--token-file",
      "/run/ekklesia-tunnel/token",
    ]);
    expect(tunnel?.volumes).toEqual([
      {
        type: "bind",
        source: "${EKKLESIA_TUNNEL_TOKEN_DIR:-/etc/ekklesia/tunnel}",
        target: "/run/ekklesia-tunnel",
        read_only: true,
        bind: { create_host_path: false },
      },
    ]);
  });

  it("routes only the API's own paths, overwrites the forwarding header, and never ships local_certs", async () => {
    const caddyfile = await text("Caddyfile.example");
    const directives = caddyfile
      .split("\n")
      .filter((line) => !line.trim().startsWith("#"))
      .join("\n");

    expect(directives).toContain("@ekklesia path / /api/* /display/* /assets/*");
    // The Dashboard's other pages (ADR 0057): every top-level name shaped like a module id, and
    // nothing else, so the API — which knows the installed modules — decides page or 404.
    expect(directives).toContain(
      `@dashboardPage path_regexp dashboardPage ${DASHBOARD_PAGE_PATTERN}`,
    );
    expect(directives).toMatch(/handle @dashboardPage \{\s*reverse_proxy api:3000 \{/u);
    expect(directives).toContain("header_up X-Forwarded-For {client_ip}");
    expect(directives).toContain("header_up -CF-Connecting-IP");
    expect(directives).toContain("trusted_proxies static {$EKKLESIA_TUNNEL_ADDRESS}/32");
    expect(directives).toContain("header_up Host {host}");
    expect(directives).toContain("tls_trust_pool file /etc/caddy/ekklesia-ca.crt");
    // Caddy's internal CA is a test-only substitution made by scripts/smoke-deploy.sh.
    expect(directives).not.toContain("local_certs");
    expect(directives).not.toMatch(/tls\s+internal/u);
  });
});

/** The proxies' Dashboard-page matcher: a module id's grammar (`@ekklesia/contracts`) as the first
 * segment, then anything. Checked against real paths below so the regular expression itself is
 * tested, not just its spelling. */
const DASHBOARD_PAGE_PATTERN = "^/[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:/.*)?$";

describe("the backup service (ADR 0102 §11, §12)", () => {
  it("runs a pinned, hardened, append-only REST server over TLS 1.3, on an internal network with no port", async () => {
    const backup = await compose("compose.backup.yaml");
    const services = backup.services ?? {};
    expect(Object.keys(services).sort()).toEqual(["job", "prune", "rest-server", "restic"]);
    expect(backup.networks?.backup?.internal).toBe(true);
    for (const [name, service] of Object.entries(services)) {
      // The job's image is the installation's pinned PostgreSQL image, which the installer names.
      if (name === "job")
        expect(service.image).toBe("${EKKLESIA_BACKUP_JOB_IMAGE:?the pinned PostgreSQL image}");
      else expect(service.image, name).toMatch(DIGEST_PINNED);
      expect(service.ports, name).toBeUndefined();
      expect(service.build, name).toBeUndefined();
      expect(service.read_only, name).toBe(true);
      expect(service.cap_drop, name).toEqual(["ALL"]);
      // The job alone reads files other users own, as it stages them (below); nothing else is added.
      expect(service.cap_add, name).toEqual(name === "job" ? ["DAC_READ_SEARCH"] : undefined);
      expect(service.security_opt, name).toContain("no-new-privileges:true");
      // The prune alone has no network at all: it reads the repository on the share directly.
      expect(service.network_mode, name).toBe(name === "prune" ? "none" : undefined);
    }
    // Attended pruning (slice S6c): the client's own pinned restic image, only in its own profile, and
    // given nothing but what the installer mounts and R on its standard input.
    const prune = services.prune;
    expect(prune?.image).toBe(services.restic?.image);
    expect(prune?.profiles).toEqual(["prune"]);
    expect(prune?.networks).toBeUndefined();
    expect(prune?.volumes).toBeUndefined();
    expect(prune?.environment).toEqual({
      RESTIC_REPOSITORY: "/repository",
      RESTIC_CACHE_DIR: "/work/cache",
      TMPDIR: "/work/tmp",
    });
    expect(JSON.stringify(prune)).not.toMatch(/PASSWORD|credentials|htpasswd/iu);
    const server = services["rest-server"];
    expect(server?.image).toMatch(/^restic\/rest-server:/u);
    expect(server?.command).toEqual(
      expect.arrayContaining([
        "--append-only",
        "--private-repos",
        "--tls",
        "--tls-min-ver=1.3",
        "--htpasswd-file=/config/htpasswd",
        "--path=/data",
      ]),
    );
    expect(server?.command?.some((argument) => /no-auth|prometheus-no-auth/u.test(argument))).toBe(
      false,
    );
    expect(Object.keys(server?.networks ?? {})).toEqual(["backup"]);
    const volumes = (server?.volumes ?? []) as ComposeVolume[];
    // The share's directory is never created by Compose, so an unmounted share stops the service;
    // its configuration is read-only.
    expect(volumes.find((volume) => volume.target === "/data")).toMatchObject({
      type: "bind",
      source: expect.stringMatching(/^\$\{EKKLESIA_BACKUP_DATA_DIR:\?/u),
      bind: { create_host_path: false },
    });
    expect(volumes.find((volume) => volume.target === "/config")).toMatchObject({
      type: "bind",
      read_only: true,
      bind: { create_host_path: false },
    });
  });

  it("starts the server only through its gate, which requires the share at /data over SMB 3 with seal", async () => {
    const server = (await compose("compose.backup.yaml")).services?.["rest-server"];
    expect(server?.environment).toEqual({
      EKKLESIA_BACKUP_SHARE: expect.stringMatching(/^\$\{EKKLESIA_BACKUP_SHARE:\?/u),
    });
    const entrypoint = server?.entrypoint ?? [];
    expect(entrypoint).toHaveLength(4);
    expect(entrypoint.slice(0, 2)).toEqual(["/bin/sh", "-euc"]);
    expect(entrypoint[3]).toBe("rest-server");
    // The gate as Compose passes it ($$ is a literal $), reading a mount table of the test's own.
    const work = await mkdtemp(path.join(tmpdir(), "ekklesia-backup-gate-"));
    try {
      const gate = (entrypoint[2] ?? "")
        .replaceAll("$$", "$")
        .replace("/proc/self/mountinfo", path.join(work, "mountinfo"));
      expect(gate.trimEnd().split("\n").at(-1)).toBe('exec rest-server "$@"');
      await writeFile(path.join(work, "rest-server"), '#!/bin/sh\necho "STARTED $*"\n');
      await chmod(path.join(work, "rest-server"), 0o755);
      const SEALED =
        "rw,vers=3.1.1,cache=strict,username=backup,uid=0,forceuid,gid=0,forcegid,addr=192.0.2.10,seal,rsize=4194304";
      const start = async (mountLine: string, share = "//nas.example.org/Backups") => {
        await writeFile(
          path.join(work, "mountinfo"),
          `22 1 8:1 / / rw,relatime - ext4 /dev/sda1 rw\n${mountLine}\n`,
        );
        try {
          const { stdout } = await promisify(execFile)(
            "sh",
            ["-euc", gate, "rest-server", "--path=/data", "--append-only"],
            {
              env: {
                PATH: `${work}:${process.env.PATH ?? "/usr/bin:/bin"}`,
                EKKLESIA_BACKUP_SHARE: share,
              },
            },
          );
          return { code: 0, output: stdout };
        } catch (error) {
          const failure = error as { code?: number; stderr?: string };
          return { code: failure.code, output: failure.stderr ?? "" };
        }
      };
      const at = (fstype: string, source: string, options: string) =>
        `100 25 0:50 /ekklesia-backups /data rw,nosuid,nodev,noexec,relatime - ${fstype} ${source} ${options}`;
      // The share, over SMB 3 with seal: the server starts, with its arguments.
      expect(await start(at("cifs", "//NAS.example.org/backups", SEALED))).toEqual({
        code: 0,
        output: "STARTED --path=/data --append-only\n",
      });
      expect(
        (await start(at("smb3", "//nas.example.org/backups", SEALED.replace("3.1.1", "3")))).code,
      ).toBe(0);
      // Anything else: the server never starts.
      for (const [line, share] of [
        [at("cifs", "//nas.example.org/backups", SEALED.replace(",seal", "")), undefined],
        [
          at("cifs", "//nas.example.org/backups", SEALED.replace("vers=3.1.1", "vers=2.1")),
          undefined,
        ],
        [at("cifs", "//other.example.org/backups", SEALED), undefined],
        [at("ext4", "/dev/sda1", "rw,seal,vers=3"), undefined],
        ["30 22 8:1 /var/lib/ekklesia /data rw - ext4 /dev/sda1 rw", undefined],
        ["", undefined],
        [at("cifs", "//nas.example.org/backups", SEALED), ""],
      ] as const) {
        const result = await start(line, share);
        expect(result.code, line).toBe(78);
        expect(result.output).toContain(
          "/data is not the backup share mounted over SMB 3 with encryption required by the client",
        );
        expect(result.output).not.toContain("STARTED");
      }
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });

  it("runs the backup job as a one-shot client on the backup network and the installation's database network", async () => {
    const backup = await compose("compose.backup.yaml");
    const job = backup.services?.job;
    expect(job?.profiles).toEqual(["job"]);
    expect(job?.entrypoint).toEqual(["/bin/sh", "-euc"]);
    expect(job?.environment).toEqual({
      RESTIC_CACERT: "/ca/ca.crt",
      RESTIC_REPOSITORY_FILE: "/credentials/repository",
      RESTIC_PASSWORD_FILE: "/credentials/key",
      TZ: "UTC",
    });
    expect(job?.env_file).toBeUndefined();
    expect(job?.tmpfs).toEqual(["/tmp"]);
    expect(job?.networks as unknown).toEqual(["backup", "data"]);
    // It only joins the installation's own database network, made by the installation's project.
    expect(backup.networks?.data).toEqual({
      external: true,
      name: "${EKKLESIA_BACKUP_DATA_NETWORK:?the installation's database network}",
    });
    const volumes = (job?.volumes ?? []) as ComposeVolume[];
    expect(volumes.map((volume) => [volume.target, volume.read_only])).toEqual([
      ["/ca/ca.crt", true],
      ["/usr/local/bin/restic", true],
      ["/run/backup/database-ca.crt", true],
      ["/run/backup/backup.env", true],
    ]);
  });

  it("gives the restic client its credentials only as files, never as values", async () => {
    const client = (await compose("compose.backup.yaml")).services?.restic;
    expect(client?.profiles).toEqual(["client"]);
    expect(client?.image).toMatch(/^restic\/restic:/u);
    expect(client?.environment).toEqual({
      RESTIC_CACERT: "/ca/ca.crt",
      RESTIC_REPOSITORY_FILE: "/credentials/repository",
      RESTIC_PASSWORD_FILE: "/credentials/key",
      RESTIC_CACHE_DIR: "/tmp/restic-cache",
    });
    expect(client?.env_file).toBeUndefined();
    const volumes = (client?.volumes ?? []) as ComposeVolume[];
    // Only the CA's certificate: each run mounts its own repository's credentials.
    expect(volumes).toHaveLength(1);
    expect(volumes[0]).toMatchObject({ target: "/ca/ca.crt", read_only: true });
  });
});

describe("the proxies' Dashboard-page matcher", () => {
  const matcher = new RegExp(DASHBOARD_PAGE_PATTERN, "u");

  it("forwards every Dashboard page and module-shaped name", () => {
    for (const path of [
      "/settings",
      "/settings/devices/6f1c2d3e-4a5b-4c6d-8e7f-9a0b1c2d3e4f",
      "/account",
      "/signage",
      "/signage/",
      "/signage/timelines",
      "/sunday-production",
      "/definitely-not-a-real-module",
    ]) {
      expect(matcher.test(path), path).toBe(true);
    }
  });

  it("forwards nothing that could not be a module id", () => {
    for (const path of [
      "/",
      "/favicon.ico",
      "/robots.txt",
      "/.well-known/x",
      "/Signage",
      "/-x",
      "/1x",
      "//signage",
      "/a--b",
    ]) {
      expect(matcher.test(path), path).toBe(false);
    }
  });
});

describe("split-origin reference proxy", () => {
  it("serves the Dashboard's page, its deep links, and its script on the Dashboard hostname, and no API", async () => {
    const caddyfile = await text("Caddyfile.split.example");
    const directives = caddyfile
      .split("\n")
      .filter((line) => !line.trim().startsWith("#"))
      .join("\n");

    expect(directives).toContain("@dashboard path / /assets/ekklesia-dashboard/*");
    expect(directives).toContain(`path_regexp dashboardPage ${DASHBOARD_PAGE_PATTERN}`);
    // The API's own namespaces stay refused on the Dashboard hostname even though they are shaped
    // like a module id.
    expect(directives).toContain("not path /api /api/* /display /display/* /assets /assets/*");
    // The API hostname still serves no Dashboard page at all.
    expect(directives).toContain("@api path /api/* /display/* /assets/ekklesia-display/*");
  });
});

describe("Dashboard mail's directory (ADR 0107, D8)", () => {
  const mailTarget = "/var/lib/ekklesia/mail";
  const mount = (service: ComposeService | undefined) =>
    (service?.volumes ?? []).find(
      (volume): volume is ComposeVolume =>
        typeof volume === "object" && volume.target === mailTarget,
    );

  it("lets the API alone write it, migrate read it, and Compose create only an empty directory", async () => {
    const services = (await compose("compose.yaml")).services ?? {};
    const expected = {
      type: "bind",
      source: "${EKKLESIA_MAIL_HOST_DIR:-/var/lib/ekklesia/mail}",
      target: mailTarget,
      // The one host directory Compose may create: empty and root-owned, which the API treats as
      // uninitialized and starts with Dashboard mail off.
      bind: { create_host_path: true },
    };
    expect(mount(services.api)).toEqual(expected);
    expect(mount(services.migrate)).toEqual({ ...expected, read_only: true });
    for (const name of ["api", "migrate"]) {
      expect(services[name]?.environment?.EKKLESIA_MAIL_DIR, name).toBe(mailTarget);
      // The rest of the API's environment and mounts are the shared ones, unchanged.
      expect(services[name]?.environment?.EKKLESIA_MODULES_DIR, name).toBe(
        "/var/lib/ekklesia/modules",
      );
      expect(services[name]?.read_only, name).toBe(true);
    }
    for (const [name, service] of Object.entries(services)) {
      if (name !== "api" && name !== "migrate") {
        expect(mount(service), name).toBeUndefined();
        expect(JSON.stringify(service), name).not.toMatch(/MAIL_DIR|ekklesia\/mail/u);
      }
    }
    for (const overlay of ["compose.proxy.yaml", "compose.tunnel.yaml"]) {
      expect(JSON.stringify(await compose(overlay)), overlay).not.toMatch(
        /MAIL_DIR|ekklesia\/mail/u,
      );
    }
  });

  it("is the API's one writable host path besides /tmp (ADR 0102 §10)", async () => {
    const services = (await compose("compose.yaml")).services ?? {};
    for (const name of ["api", "migrate"]) {
      const writable = (services[name]?.volumes ?? []).filter((volume) =>
        typeof volume === "string" ? !volume.endsWith(":ro") : volume.read_only !== true,
      );
      expect(writable, name).toEqual(name === "api" ? [mount(services.api)] : []);
    }
  });

  it("names the host directory with its own variable, and never the API's", async () => {
    const composeEnvironment = await text("env/compose.env.example");
    expect(composeEnvironment).toMatch(/^# ?EKKLESIA_MAIL_HOST_DIR=\/var\/lib\/ekklesia\/mail$/mu);
    expect(composeEnvironment).not.toMatch(/^#? ?EKKLESIA_MAIL_DIR=/mu);
    // The API's env file never moves the directory away from the mount.
    expect(envAssignments(await text("env/ekklesia.env.example")).has("EKKLESIA_MAIL_DIR")).toBe(
      false,
    );
  });
});

describe("the audit worker and its signing key (ADR 0080 §6, ADR 0084 §6, #197)", () => {
  const keyTarget = "/run/ekklesia/audit-key";
  const auditTarget = "/var/lib/ekklesia/audit";
  const mount = (service: ComposeService | undefined, target: string) =>
    (service?.volumes ?? []).find(
      (volume): volume is ComposeVolume => typeof volume === "object" && volume.target === target,
    );

  it("mounts the signing key's directory into the audit worker alone, read-only, never created by Compose", async () => {
    const services = (await compose("compose.yaml")).services ?? {};
    expect(mount(services.audit, keyTarget)).toEqual({
      type: "bind",
      source: "${EKKLESIA_AUDIT_KEY_HOST_DIR:-/etc/ekklesia/audit-key}",
      target: keyTarget,
      read_only: true,
      bind: { create_host_path: false },
    });
    for (const [name, service] of Object.entries(services)) {
      if (name !== "audit") {
        expect(mount(service, keyTarget), name).toBeUndefined();
        expect(JSON.stringify(service), name).not.toMatch(/audit-key|SIGNING_KEY/u);
      }
    }
    for (const overlay of ["compose.proxy.yaml", "compose.tunnel.yaml"]) {
      expect(JSON.stringify(await compose(overlay)), overlay).not.toMatch(/audit/u);
    }
  });

  it("lets the worker alone write the audit directory, migrate read it, and the API reach neither", async () => {
    const services = (await compose("compose.yaml")).services ?? {};
    const audit = mount(services.audit, auditTarget);
    expect(audit).toMatchObject({
      type: "bind",
      source: "${EKKLESIA_AUDIT_HOST_DIR:-/var/lib/ekklesia/audit}",
      bind: { create_host_path: false },
    });
    expect(audit?.read_only).toBeUndefined();
    expect(mount(services.migrate, auditTarget)).toMatchObject({
      source: "${EKKLESIA_AUDIT_HOST_DIR:-/var/lib/ekklesia/audit}",
      read_only: true,
    });
    expect(services.migrate?.environment).toMatchObject({
      EKKLESIA_AUDIT_DIR: auditTarget,
      EKKLESIA_AUDIT_PUBLIC_KEY_FILE: `${auditTarget}/signing-key.pub`,
    });
    for (const name of ["api", "migrations", "provision", "postgres", "object-storage"]) {
      expect(mount(services[name], auditTarget), name).toBeUndefined();
      expect(JSON.stringify(services[name]?.environment ?? {}), name).not.toContain(
        "EKKLESIA_AUDIT",
      );
    }
  });

  it("runs the worker hardened, on the database network only, with no module storage", async () => {
    const audit = (await compose("compose.yaml")).services?.audit;
    expect(audit?.command).toEqual(["node", "core/dist/cli/audit-worker.js"]);
    expect(audit?.init).toBe(true);
    expect(audit?.read_only).toBe(true);
    expect(audit?.cap_drop).toEqual(["ALL"]);
    expect(audit?.security_opt).toContain("no-new-privileges:true");
    // Its own liveness check, never the image's API probe.
    expect(audit?.healthcheck?.disable).toBeUndefined();
    // Readiness, not liveness alone: unhealthy while either job has stopped (ADR 0084 P4).
    expect(audit?.healthcheck?.test).toEqual([
      "CMD",
      "node",
      "core/dist/cli/audit-worker-health.js",
    ]);
    expect(Object.keys(audit?.networks ?? {})).toEqual(["data"]);
    expect(audit?.profiles).toBeUndefined();
    expect(audit?.environment).toEqual({
      EKKLESIA_AUDIT_DIR: auditTarget,
      EKKLESIA_AUDIT_SIGNING_KEY_FILE:
        "${EKKLESIA_AUDIT_SIGNING_KEY_FILE-/run/ekklesia/audit-key/signing-key.pem}",
    });
    expect(JSON.stringify(audit)).not.toContain("modules");
  });

  it("creates the key in a container with no network, as the image's user, never replacing one", async () => {
    const script = await text("scripts/create-audit-key.sh");
    expect(script).toContain("--network none");
    expect(script).toContain("--user 1000:1000");
    expect(script).toContain("chown 1000:1000 /key");
    expect(script).toContain("chmod 700 /key");
    expect(script).toContain("audit-signing-key.js create");
    // The private key never passes through the shell: nothing reads it back or pipes it anywhere.
    expect(script).not.toMatch(/cat |signing-key\.pem[^.\s]*\s*[|>]/u);
    expect(script).toMatch(/a key already exists in that directory; it is never replaced/u);
  });
});

describe("reference deployment env examples", () => {
  it("document the password breach check, and leave it off (ADR 0101 §6, decision D)", async () => {
    const example = await text("env/ekklesia.env.example");
    expect(example).toContain("# EKKLESIA_PASSWORD_BREACH_CHECK=off");
    expect(envAssignments(example).has("EKKLESIA_PASSWORD_BREACH_CHECK")).toBe(false);
  });

  it("contain no secret values", async () => {
    const secretKeys = new Map([
      ["env/ekklesia.env.example", ["EKKLESIA_IDENTITY_SECRET", "S3_ACCESS_KEY", "S3_SECRET_KEY"]],
      ["env/postgres.env.example", ["POSTGRES_PASSWORD"]],
      ["env/migrations.env.example", ["EKKLESIA_DATABASE_CA"]],
      ["env/audit.env.example", ["EKKLESIA_DATABASE_CA"]],
      ["env/module-database.env.example", ["EKKLESIA_MODULE_DATABASE_SECRET"]],
      ["env/object-storage.env.example", ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"]],
    ]);
    for (const [file, keys] of secretKeys) {
      const assignments = envAssignments(await text(file));
      for (const key of keys) {
        expect(assignments.get(key), `${file} ${key}`).toBe("");
      }
    }
    const ekklesia = envAssignments(await text("env/ekklesia.env.example"));
    expect(ekklesia.get("DATABASE_URL")).toBe(
      "postgresql://<database>_runtime:<password>@postgres:5432/<database>",
    );
    const migrations = envAssignments(await text("env/migrations.env.example"));
    expect([...migrations.keys()].sort()).toEqual([
      "EKKLESIA_DATABASE_CA",
      "EKKLESIA_DATABASE_TLS_MODE",
      "EKKLESIA_MIGRATION_DATABASE_URL",
    ]);
    expect(migrations.get("EKKLESIA_MIGRATION_DATABASE_URL")).toBe(
      "postgresql://<database>_owner:<password>@postgres:5432/<database>",
    );
    expect(migrations.get("EKKLESIA_DATABASE_TLS_MODE")).toBe("verify-full");
    // The audit worker's file: the sealer role's connection and its TLS, and nothing else (P4).
    const audit = envAssignments(await text("env/audit.env.example"));
    expect([...audit.keys()].sort()).toEqual([
      "EKKLESIA_DATABASE_CA",
      "EKKLESIA_DATABASE_TLS_MODE",
      "EKKLESIA_SEALER_DATABASE_URL",
    ]);
    expect(audit.get("EKKLESIA_SEALER_DATABASE_URL")).toBe(
      "postgresql://<database>_sealer:<password>@postgres:5432/<database>",
    );
    expect(ekklesia.get("EKKLESIA_DATABASE_TLS_MODE")).toBe("verify-full");
    expect(ekklesia.get("S3_ENDPOINT")).toBe("https://object-storage:8443");
  });

  it("names every variable Core's host configuration reads", async () => {
    // The single place executables read the environment (core/src/host/configuration.ts). A new
    // variable there without a line here would leave an operator guessing.
    const hostConfiguration = await readFile(
      path.join(repositoryRoot, "core", "src", "host", "configuration.ts"),
      "utf8",
    );
    const read = new Set(
      [...hostConfiguration.matchAll(/environment\.([A-Z][A-Z0-9_]+)/gu)].map((match) => match[1]),
    );
    const example = await text("env/ekklesia.env.example");
    // Set by the image, not by an operator.
    read.delete("NODE_ENV");
    // Read only so the API can refuse to start with it (ADR 0084 §6): the owner role's credential
    // must never be in the API's env file, so the example must not offer it.
    read.delete("EKKLESIA_MIGRATION_DATABASE_URL");
    expect(example).not.toContain("EKKLESIA_MIGRATION_DATABASE_URL");
    // Likewise the sealer role's (ADR 0084 P4): it lives in audit.env alone.
    read.delete("EKKLESIA_SEALER_DATABASE_URL");
    expect(example).not.toContain("EKKLESIA_SEALER_DATABASE_URL");
    // And the backup role's (ADR 0102 §6): it lives in backup.env alone.
    read.delete("EKKLESIA_BACKUP_DATABASE_URL");
    expect(example).not.toContain("EKKLESIA_BACKUP_DATABASE_URL");
    // The API reads it, but from a file of its own, module-database.env (ADR 0153 §2).
    read.delete("EKKLESIA_MODULE_DATABASE_SECRET");
    expect(envAssignments(example).has("EKKLESIA_MODULE_DATABASE_SECRET")).toBe(false);
    // Guards against a pattern that silently stops matching and checks nothing.
    expect(read.size).toBeGreaterThan(20);
    for (const name of read) {
      expect(example, String(name)).toMatch(new RegExp(`^#? ?${name}=`, "mu"));
    }
    expect(example).toContain("EKKLESIA_MODULE_SECRET__<MODULE_ID>__<KEY>=");
  });
});

describe("installation-owned module storage (ADR 0048)", () => {
  const modulesTarget = "/var/lib/ekklesia/modules";

  function moduleMount(service: ComposeService | undefined): ComposeVolume | undefined {
    return (service?.volumes ?? []).find(
      (volume): volume is ComposeVolume =>
        typeof volume === "object" && volume.target === modulesTarget,
    );
  }

  it.each([
    "api",
    "migrate",
    "migrations",
    "provision",
  ])("mounts host module storage read-only into %s, and never lets Compose create it", async (name) => {
    const service = (await compose("compose.yaml")).services?.[name];
    expect(moduleMount(service)).toEqual({
      bind: { create_host_path: false },
      read_only: true,
      source: "${EKKLESIA_MODULES_HOST_DIR:-/var/lib/ekklesia/modules}",
      target: modulesTarget,
      type: "bind",
    });
    // The process reads exactly the directory the mount provides.
    expect(service?.environment?.EKKLESIA_MODULES_DIR).toBe(modulesTarget);
    // Read-only everywhere else too: the mount is the only module storage there is.
    expect(service?.read_only).toBe(true);
  });

  it("mounts module storage into nothing but the API and the operator commands", async () => {
    const services = (await compose("compose.yaml")).services ?? {};
    for (const [name, service] of Object.entries(services)) {
      if (!["api", "migrate", "migrations", "provision"].includes(name)) {
        expect(moduleMount(service), name).toBeUndefined();
      }
    }
    for (const overlay of ["compose.proxy.yaml", "compose.tunnel.yaml"]) {
      for (const [name, service] of Object.entries((await compose(overlay)).services ?? {})) {
        expect(moduleMount(service), `${overlay} ${name}`).toBeUndefined();
      }
    }
  });

  it("names the host-side directory with its own variable, never EKKLESIA_MODULES_DIR", async () => {
    const composeEnvironment = await text("env/compose.env.example");
    expect(composeEnvironment).toMatch(
      /^# ?EKKLESIA_MODULES_HOST_DIR=\/var\/lib\/ekklesia\/modules$/mu,
    );
    expect(composeEnvironment).not.toMatch(/^#? ?EKKLESIA_MODULES_DIR=/mu);
    // The API's own env file must not move the directory away from the mount.
    expect(envAssignments(await text("env/ekklesia.env.example")).has("EKKLESIA_MODULES_DIR")).toBe(
      false,
    );
  });

  it("builds an image that holds no modules and points at empty module storage", async () => {
    const dockerfile = await text("Dockerfile");
    const ignore = await readFile(path.join(repositoryRoot, ".dockerignore"), "utf8");
    expect(ignore).toMatch(/^\/modules$/mu);
    expect(dockerfile).toMatch(/EKKLESIA_MODULES_DIR=\/var\/lib\/ekklesia\/modules/u);
    expect(dockerfile).toContain("install -d -o root -g root -m 0755 /var/lib/ekklesia/modules");
    // Nothing from a module or the module template is copied into, or installed for, the runtime.
    expect(dockerfile).not.toMatch(/\/runtime\/modules|modules\/\*\/package\.json|templates\/\*/u);
  });
});

describe("generated secrets (ADR 0084)", () => {
  it("gives the superuser, the owner role, and the runtime role three different passwords", async () => {
    const { execFile } = await import("node:child_process");
    const { promisify } = await import("node:util");
    const { stdout } = await promisify(execFile)("sh", [
      path.join(deployDirectory, "scripts", "gen-secrets.sh"),
    ]);
    const values = envAssignments(stdout);
    const runtime =
      /^postgresql:\/\/ekklesia_runtime:([0-9a-f]{48})@postgres:5432\/ekklesia$/u.exec(
        values.get("DATABASE_URL") ?? "",
      );
    const owner = /^postgresql:\/\/ekklesia_owner:([0-9a-f]{48})@postgres:5432\/ekklesia$/u.exec(
      values.get("EKKLESIA_MIGRATION_DATABASE_URL") ?? "",
    );
    const superuser = values.get("POSTGRES_PASSWORD") ?? "";
    expect(runtime?.[1]).toBeDefined();
    expect(owner?.[1]).toBeDefined();
    expect(superuser).toMatch(/^[0-9a-f]{48}$/u);
    expect(new Set([runtime?.[1], owner?.[1], superuser]).size).toBe(3);
  });
});
