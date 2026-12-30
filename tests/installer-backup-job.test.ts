import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  INSTALLATION,
  Installation,
  removeScratch,
  repositoryRoot,
} from "./backup-test-support.js";

/**
 * The backup job's run (ADR 0102 §11; slice S6b), with its containers stubbed: the configuration is
 * staged from the allowlist alone, never with what is never backed up; the parts run in order, then
 * `restic check`, then the manifest last, so a manifest on the share always marks a checked run;
 * staging is removed whatever happens, and one a crashed run left
 * is removed and reported; and the result reaches the status file, failed runs too. The job's own
 * scripts (the streamed dump read back by pg_restore, the files part's count, the manifest snapshot)
 * run against the real images and the real backup service in scripts/test-backup-share-host.sh.
 */

afterAll(removeScratch);

const HEX = (character: string) => character.repeat(64);

/** An installation as the install run leaves it with a share: what the job's checks look for. */
/** Docker's listings, for the installer's ownership checks: see the fixture's own comment. */
const dockerListings = path.join(
  repositoryRoot,
  "tests",
  "fixtures",
  "backup-service",
  "docker-listings.sh",
);

async function configured(): Promise<Installation> {
  const installation = await Installation.create();
  await installation.recordDestination();
  const etc = path.join(installation.work, "etc");
  await writeFile(
    path.join(etc, "backup", "repositories"),
    `computer=church-server\ndata=${HEX("d")}\nanchors=${HEX("a")}\n`,
  );
  await writeFile(path.join(etc, "backup-storage.yaml"), "services: {}\n");
  await writeFile(path.join(etc, "composition"), "kind=development\nrevision=0123abcd\n");
  await mkdir(path.join(installation.work, "state", "modules", "example"), { recursive: true });
  await writeFile(path.join(installation.work, "state", "modules", "example", "module.js"), "1\n");
  return installation;
}

/**
 * The job's containers, stubbed: object storage's export writes two objects; each job script answers
 * as the real one does, logging its order; `FAIL` names a part that fails.
 */
const STUBS = [
  "add_ingress_overlay() { :; }; verify_backup_job() { :; }; check_backup_transport() { printf encrypted; }",
  "step_recorded_inputs() { printf 'sha256:x'; }; backup_recovery_enrolled() { :; }",
  'backup_compose() { printf "service %s\\n" "$*" >>"$WORK/order"; }',
  "compose() {",
  '  local volume=""',
  '  while (($#)); do [[ "$1" != --volume ]] || volume="${2%%:*}"; shift; done',
  '  printf "export\\n" >>"$WORK/order"',
  '  [[ "${FAIL-}" != export ]] || return 1',
  '  mkdir -p "$volume/objects" && printf one >"$volume/objects/00000001" && printf two >"$volume/objects/00000002"',
  "  printf '{}\\n' >\"$volume/objects.jsonl\"; printf '[]\\n' >\"$volume/buckets.json\"",
  "}",
  "backup_job() {",
  "  local volumes=() script",
  "  shift",
  '  while [[ "$1" == --volume || "$1" == --env ]]; do [[ "$1" != --volume ]] || volumes+=("$2"); shift 2; done',
  '  script="$1"',
  '  case "$script" in',
  '  "$BACKUP_DATABASE_SCRIPT") echo database >>"$WORK/order"; [[ "${FAIL-}" != database ]] || return 1; echo "database $(printf d%.0s {1..64}) 42" ;;',
  '  "$BACKUP_FILES_SCRIPT")',
  '    echo files >>"$WORK/order"; [[ "${FAIL-}" != files ]] || return 1',
  '    printf "%s\\n" "${volumes[@]}" >"$WORK/files-volumes"',
  '    local count=0 volume; for volume in "${volumes[@]}"; do count=$((count + $(find "${volume%%:*}" -type f | wc -l))); done',
  '    echo "files $(printf f%.0s {1..64}) $count" ;;',
  '  "$BACKUP_MANIFEST_SCRIPT") echo manifest >>"$WORK/order"; cat >"$WORK/manifest.json"; [[ "${FAIL-}" != manifest ]] || return 1; echo "manifest $(printf e%.0s {1..64})" ;;',
  '  *check*) echo check >>"$WORK/order"; [[ "${FAIL-}" != check ]] ;;',
  "  esac",
  "}",
].join("\n");

async function backup(
  installation: Installation,
  fail = "",
): Promise<{ code: number | null; output: string }> {
  return installation.run(`${STUBS}\nFAIL=${JSON.stringify(fail)}\ncommand_backup`);
}

async function status(installation: Installation): Promise<Record<string, string>> {
  return Object.fromEntries(
    (await installation.lines("state/backup-status")).map((line) => {
      const at = line.indexOf("=");
      return [line.slice(0, at), line.slice(at + 1)];
    }),
  );
}

describe("the configuration a backup stages", () => {
  async function populate(installation: Installation): Promise<void> {
    const etc = path.join(installation.work, "etc");
    const files: Record<string, string> = {
      ".ekklesia-installation": "installation\n",
      "compose.env": "EKKLESIA_IMAGE=x\n",
      "resources.yaml": "services: {}\n",
      network: "subnet=x\n",
      modules: "selection=0\n",
      "first-use": "password-breach-check=off\n",
      "storage-encryption.verifications": "\n",
      "ingress.yaml": "networks: {}\n",
      "env/ekklesia.env": "DATABASE_URL=x\n",
      "env/audit.env": "x\n",
      "env/backup.env": "x\n",
      "env/migrations.env": "x\n",
      "env/postgres.env": "x\n",
      "env/object-storage.env": "x\n",
      "tls/ca.crt": "ca\n",
      "tls/ca.key": "ca key\n",
      "tls/site-ca/site-ca.key": "site CA key\n",
      "compose/compose.yaml": "services: {}\n",
      "compose/postgres/pg_hba.conf": "hostssl\n",
      "routes/Caddyfile": "routes\n",
      "routing/Caddyfile": "routing\n",
      "routing/revoked.json": "[]\n",
      // Never backed up:
      "env/tunnel.env": "TUNNEL_TOKEN=x\n",
      "routing/dns/token": "dns token\n",
      "backup/credentials/data/key": "U\n",
      "unknown.conf": "not on the allowlist\n",
    };
    for (const [name, content] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(etc, name)), { recursive: true });
      await writeFile(path.join(etc, name), content);
    }
    await mkdir(path.join(installation.work, "state", "mail"), { recursive: true });
    await writeFile(path.join(installation.work, "state", "mail", "mail.json"), '{"mode":"x"}\n');
  }

  async function staged(directory: string): Promise<string[]> {
    const entries = await readdir(directory, { recursive: true, withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(directory, path.join(entry.parentPath, entry.name)))
      .sort();
  }

  it("copies the allowlist alone, with the trust state, and never the signing key, credentials or tokens", async () => {
    const installation = await Installation.create();
    await populate(installation);
    const result = await installation.run(
      'stage_configuration "$WORK/out"; printf "mail=%s\\n" "$staged_mail"',
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("mail=included");
    expect(await staged(path.join(installation.work, "out"))).toEqual(
      [
        "etc/.ekklesia-installation",
        "etc/compose.env",
        "etc/compose/compose.yaml",
        "etc/compose/postgres/pg_hba.conf",
        "etc/env/audit.env",
        "etc/env/backup.env",
        "etc/env/ekklesia.env",
        "etc/env/migrations.env",
        "etc/env/object-storage.env",
        "etc/env/postgres.env",
        "etc/first-use",
        "etc/ingress.yaml",
        "etc/modules",
        "etc/network",
        "etc/resources.yaml",
        "etc/routes/Caddyfile",
        "etc/routing/Caddyfile",
        "etc/routing/revoked.json",
        "etc/storage-encryption.verifications",
        "etc/tls/ca.crt",
        "etc/tls/ca.key",
        "etc/tls/site-ca/site-ca.key",
        "state/installation.json",
        "state/mail/mail.json",
      ].sort(),
    );
    expect(await installation.mode("out/etc/env/ekklesia.env")).toBe(
      await installation.mode("etc/env/ekklesia.env"),
    );
  });

  it("leaves mail's settings out while a transition is under way", async () => {
    const installation = await Installation.create();
    await populate(installation);
    await writeFile(path.join(installation.work, "state", "mail", "mail.json.pending"), "{}\n");
    const result = await installation.run(
      'stage_configuration "$WORK/out"; printf "mail=%s\\n" "$staged_mail"',
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("mail=unsettled");
    expect(await installation.exists("out/state/mail/mail.json")).toBe(false);
    expect(await installation.exists("out/state/mail/mail.json.pending")).toBe(false);
  });

  it("refuses to go on if anything never backed up is in the staged copy, whatever put it there", async () => {
    const installation = await Installation.create();
    await populate(installation);
    // A removal that silently fails would leave the DNS token in the copied routing directory.
    const result = await installation.run(
      'rm() { [[ "$*" == *routing/dns* ]] || command rm "$@"; }; stage_configuration "$WORK/out"',
    );
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("routing/dns would have been backed up; it never is");
  });
});

describe("a backup run", () => {
  it("backs up the database, then the files, checks the repository, then writes the manifest last", async () => {
    const installation = await configured();
    const result = await backup(installation);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toMatch(/Backed up: run \d{8}T\d{6}Z-[0-9a-f]{8}, complete and checked/u);
    expect(
      (await installation.lines("order")).filter((line) => !line.startsWith("service")),
    ).toEqual(["database", "export", "files", "check", "manifest"]);
    // The backup service is started first, through its own gate.
    expect((await installation.lines("order"))[0]).toMatch(/^service up --detach --wait/u);

    // The files part reads the export, the configuration and module storage, all read-only.
    const volumes = await installation.lines("files-volumes");
    expect(volumes.map((volume) => volume.split(":").slice(1).join(":"))).toEqual([
      "/backup/objects:ro",
      "/backup/configuration:ro",
      "/backup/modules:ro",
    ]);

    const manifest = JSON.parse((await installation.read("manifest.json")) ?? "{}");
    const recorded = await status(installation);
    expect(manifest).toMatchObject({
      format: 1,
      run: recorded.run,
      kind: "online",
      installation: INSTALLATION,
      instance: "main",
      composition: { kind: "development", revision: "0123abcd" },
      startedAt: recorded.started,
      parts: [
        {
          part: "database",
          snapshot: HEX("d"),
          checks: [{ check: "pg_restore --list", entries: 42 }],
        },
        {
          part: "files",
          snapshot: HEX("f"),
          holds: ["objects", "configuration", "modules"],
          mail: "none",
        },
      ],
    });
    // Two objects, two export records, the configuration's files and the module's one file.
    expect(manifest.parts[1].checks[0].files).toBeGreaterThan(5);
    expect(recorded).toMatchObject({
      kind: "online",
      result: "succeeded",
      checked: "yes",
      manifest: HEX("e"),
      database: HEX("d"),
      files: HEX("f"),
    });
    expect(await installation.mode("state/backup-status")).toBe("600");
    // Staging is gone, its root kept, root's alone.
    expect(await installation.lines("state/backup-staging/.keep").catch(() => [])).toEqual([]);
    expect(await readdir(path.join(installation.work, "state", "backup-staging"))).toEqual([]);
    expect(await installation.mode("state/backup-staging")).toBe("700");
  });

  it("removes and reports the staging a crashed run left behind", async () => {
    const installation = await configured();
    const left = path.join(
      installation.work,
      "state",
      "backup-staging",
      "20261201T023000Z-0badc0de",
    );
    await mkdir(path.join(left, "objects"), { recursive: true });
    await writeFile(path.join(left, "objects", "00000001"), "plaintext object");
    const result = await backup(installation);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      "removed the staging a crashed run left behind: 20261201T023000Z-0badc0de",
    );
    expect((await status(installation))["staging-left"]).toBe("20261201T023000Z-0badc0de");
    expect(await readdir(path.join(installation.work, "state", "backup-staging"))).toEqual([]);
  });

  it("records a failed run with its reason, removes its staging, and never writes a manifest after a failed part or check", async () => {
    const parts = ["database", "export", "files", "check", "manifest"] as const;
    const reasons: Record<(typeof parts)[number], string> = {
      database: "the database could not be backed up and read back",
      export: "object storage could not be exported through the backup's read-only identity",
      files: "the files could not be backed up",
      manifest: "the run's manifest could not be written",
      check: "restic check found the data repository damaged",
    };
    for (const [index, part] of parts.entries()) {
      const installation = await configured();
      const result = await backup(installation, part);
      expect(result.code, part).toBe(1);
      expect(result.output).toContain(reasons[part]);
      const recorded = await status(installation);
      expect(recorded.result, part).toBe("failed");
      expect(recorded.reason).toContain(reasons[part]);
      expect(recorded.manifest).toBeUndefined();
      expect(await readdir(path.join(installation.work, "state", "backup-staging")), part).toEqual(
        [],
      );
      // Each part only after the one before it succeeded: no manifest after a failed part.
      expect(
        (await installation.lines("order")).filter((line) => !line.startsWith("service")),
        part,
      ).toEqual(parts.slice(0, index + 1));
      // Nothing was given to the repository as the run's manifest, unless its own write failed.
      expect(await installation.exists("manifest.json"), part).toBe(part === "manifest");
    }
  });

  it("is not refused over a container of the anchors' timer that ends as the run looks at it (#332)", async () => {
    const installation = await configured();
    const containers = "docker-ps-label=com.docker.compose.project=ekklesia-main_backup";
    await writeFile(path.join(installation.work, "fake", containers), "anchors\n");
    await writeFile(path.join(installation.work, "fake", "docker-ends-anchors"), "");
    const result = await installation.run(
      `${STUBS}\nsource ${JSON.stringify(dockerListings)}\ncommand_backup`,
    );
    expect(result.code, result.output).toBe(0);
    expect(await installation.read(`fake/${containers}`)).toBe("");
    expect((await status(installation)).result).toBe("succeeded");
  });

  it("runs nothing unless backups are configured, set up, enrolled and on the encrypted share", async () => {
    const cases: [string, string, (installation: Installation) => Promise<void>][] = [
      [
        "",
        "backups are not configured",
        async (installation) => {
          await installation.run('rm -f "$WORK/etc/backup/repositories"');
        },
      ],
      ["step_recorded_inputs() { :; }", "the backup job is not set up yet", async () => {}],
      [
        "backup_recovery_enrolled() { return 1; }",
        "the recovery kit is not made yet",
        async () => {},
      ],
      [
        "check_backup_transport() { printf not-mounted; }",
        "the backup share is not mounted with encryption required; nothing was backed up",
        async () => {},
      ],
      [
        // Docker's listings stubbed: a same-named backup project another installation left.
        `source ${JSON.stringify(dockerListings)}`,
        "a Docker container of project ekklesia-main_backup exists that this installation did not create",
        async (installation) => {
          await writeFile(
            path.join(
              installation.work,
              "fake",
              "docker-ps-label=com.docker.compose.project=ekklesia-main_backup",
            ),
            "c1\n",
          );
          await writeFile(
            path.join(installation.work, "fake", "docker-owner-c1"),
            "7d1e9b2c-3a4f-4e5d-9c6b-0a1f2e3d4c5b",
          );
        },
      ],
    ];
    for (const [index, [override, reason, prepare]] of cases.entries()) {
      const installation = await configured();
      await prepare(installation);
      const result = await installation.run(`${STUBS}\n${override}\ncommand_backup`);
      expect(result.code, reason).not.toBe(0);
      expect(result.output).toContain(reason);
      expect(await installation.exists("order"), reason).toBe(false);
      expect(await installation.exists("state/backup-staging"), reason).toBe(false);
      // Once backups are configured, a run that cannot start is still a run: recorded, with why.
      if (index === 0) {
        expect(await installation.exists("state/backup-status"), reason).toBe(false);
      } else {
        const recorded = await status(installation);
        expect(recorded.result, reason).toBe("failed");
        expect(recorded.reason, reason).toContain(reason);
      }
      expect(
        (await readdir(path.join(installation.work, "state"))).filter((name) =>
          name.startsWith(".backup-"),
        ),
        reason,
      ).toEqual([]);
    }
  });

  it("stops a run at any failure inside it, checked or not, and records it", async () => {
    const installation = await configured();
    // A configuration file that cannot be staged: nothing in the run checks this copy by hand.
    const result = await installation.run(
      `${STUBS}\ncp() { [[ "$*" != */etc/composition* ]] || return 1; command cp "$@"; }\ncommand_backup`,
    );
    expect(result.code).toBe(1);
    const recorded = await status(installation);
    expect(recorded.result).toBe("failed");
    expect(recorded.reason).toBe("the run stopped before it completed");
    expect(recorded.manifest).toBeUndefined();
    expect(await installation.lines("order")).not.toContain("files");
    expect(await readdir(path.join(installation.work, "state", "backup-staging"))).toEqual([]);
  });

  it("carries the last successful run forward through the runs that fail after it", async () => {
    const installation = await configured();
    expect((await backup(installation)).code).toBe(0);
    const succeeded = await status(installation);
    expect(succeeded["last-success"]).toBe(`${succeeded.run} ${succeeded.completed}`);
    // With its snapshots, by which another backup place is known to have all of it.
    const parts = `${succeeded.manifest} ${succeeded.database} ${succeeded.files}`;
    expect(parts).toMatch(/^[0-9a-f]{64} [0-9a-f]{64} [0-9a-f]{64}$/u);
    expect(succeeded["last-parts"]).toBe(parts);
    // An earlier version kept them for the run itself alone.
    const file = path.join(installation.work, "state", "backup-status");
    await writeFile(file, (await readFile(file, "utf8")).replace(/^last-parts=.*\n/mu, ""));
    for (const part of ["database", "check"]) {
      expect((await backup(installation, part)).code, part).toBe(1);
      const failed = await status(installation);
      expect(failed.result, part).toBe("failed");
      expect(failed.run, part).not.toBe(succeeded.run);
      expect(failed["last-success"], part).toBe(succeeded["last-success"]);
      expect(failed["last-parts"], part).toBe(parts);
    }
  });
});

describe("the backup job's scripts", () => {
  it("read the database password from a file, never an argument or the environment", async () => {
    const installation = await Installation.create();
    const result = await installation.run('printf "%s" "$BACKUP_DATABASE_SCRIPT"');
    expect(result.code).toBe(0);
    expect(result.output).toContain("PGPASSFILE=/tmp/pgpass");
    expect(result.output).toContain("sslmode=verify-full sslrootcert=/run/backup/database-ca.crt");
    expect(result.output).toContain("--stdin-from-command");
    expect(result.output).toContain("pg_restore --list");
    expect(result.output).not.toContain("PGPASSWORD");
    // The connection string names no password: pg_dump reads it from the file.
    expect(result.output).toMatch(
      /"host=\$host port=\$port dbname=\$database user=\$user sslmode/u,
    );
    expect(result.output).not.toMatch(/dbname=[^"\n]*password/u);
  });

  it("read a dump back whole, though pg_restore stops after its list (#241)", async () => {
    const installation = await Installation.create();
    // The real script, with restic and pg_restore stubbed: the dump is larger than a pipe holds, and
    // pg_restore ends once it has its list, as the real one does. restic cut off there fails the run.
    const result = await installation.run(
      [
        'mkdir -p "$WORK/bin" "$WORK/run"',
        "printf 'EKKLESIA_BACKUP_DATABASE_URL=postgresql://backup:secret@postgres:5432/ekklesia\\n' >\"$WORK/run/backup.env\"",
        "cat >\"$WORK/bin/restic\" <<'STUB'",
        "#!/bin/bash",
        "set -e",
        'case "$1" in',
        'backup) printf \'{"message_type":"summary","snapshot_id":"%s"}\\n\' "$(printf \'d%.0s\' {1..64})" ;;',
        'dump) echo locked >"$WORK/lock"; echo "1; list"; head -c 1000000 /dev/zero; rm "$WORK/lock" ;;',
        "esac",
        "STUB",
        "cat >\"$WORK/bin/pg_restore\" <<'STUB'",
        "#!/bin/bash",
        "IFS= read -r line",
        "printf '; a comment\\n%s\\n2; another\\n' \"$line\"",
        "STUB",
        'chmod 755 "$WORK/bin/"*',
        'script="${BACKUP_DATABASE_SCRIPT//\\/run\\/backup/$WORK/run}"',
        "export WORK EKKLESIA_BACKUP_HOST=h EKKLESIA_BACKUP_RUN=r EKKLESIA_BACKUP_KIND=online",
        'PATH="$WORK/bin:$PATH" bash -euc "${script//\\/tmp\\/pgpass/$WORK/pgpass}"',
        '[[ ! -e "$WORK/lock" ]] && echo "no lock left"',
      ].join("\n"),
    );
    expect(result.output).toContain(`database ${HEX("d")} 2`);
    expect(result.output).toContain("no lock left");
    expect(result.code).toBe(0);
  });
});

describe("the backup-job step", () => {
  interface Overlay {
    services: Record<
      string,
      {
        command?: string[];
        labels?: Record<string, string>;
        volumes?: { source: string; target: string; read_only?: boolean; type: string }[];
        environment?: Record<string, string>;
        networks?: Record<string, unknown>;
        read_only?: boolean;
        cap_drop?: string[];
        security_opt?: string[];
        ports?: unknown;
        profiles?: string[];
        image?: string;
      }
    >;
  }

  /** The step's Compose calls for the installation's own project, stubbed. */
  const STEP_STUBS = [
    'compose_up() { printf "%s\\n" "$*" >>"$WORK/compose-up"; }',
    'compose() { [[ "$*" == "ps --quiet object-storage" ]] && echo 5eaweed; }',
    // chown is stubbed: what it would have made the owner, the image's user, stands in for it.
    'stat() { if [[ "$1 $2" == "-c %u %a" ]]; then command stat -c "1000 %a" "${@:3}"; else command stat "$@"; fi; }',
  ].join("\n");

  async function prepared(): Promise<Installation> {
    const installation = await Installation.create();
    await installation.recordDestination();
    await mkdir(path.join(installation.work, "etc", "env"), { recursive: true });
    await writeFile(
      path.join(installation.work, "etc", "env", "ekklesia.env"),
      [
        "S3_ENDPOINT=https://object-storage:8443",
        "S3_REGION=us-east-1",
        "S3_FORCE_PATH_STYLE=true",
        "S3_BUCKET_PREFIX=ekklesia-main",
        "S3_ACCESS_KEY=api-access-key",
        "S3_SECRET_KEY=api-secret-key-must-not-be-copied",
        "",
      ].join("\n"),
    );
    return installation;
  }

  it("makes the backup's read-only storage identity once, and object storage reads it from its own file", async () => {
    const installation = await prepared();
    const act = await installation.run(`${STEP_STUBS}\nact_backup_job`);
    expect(act.code, act.output).toBe(0);
    const credentials = await installation.lines("etc/backup/credentials/storage/credentials");
    expect(credentials).toHaveLength(2);
    expect(credentials[0]).toMatch(/^[0-9a-f]{20}$/u);
    expect(credentials[1]).toMatch(/^[0-9a-f]{64}$/u);
    expect(await installation.mode("etc/backup/credentials/storage/credentials")).toBe("400");
    // The identities file holds the backup's identity alone, with Read and List, nothing that writes.
    const identities = JSON.parse(
      (await installation.read("etc/backup/storage/identities.json")) ?? "{}",
    );
    expect(identities).toEqual({
      identities: [
        {
          name: "ekklesia-backup",
          credentials: [{ accessKey: credentials[0], secretKey: credentials[1] }],
          actions: ["Read", "List"],
        },
      ],
    });
    expect(await installation.mode("etc/backup/storage/identities.json")).toBe("600");
    expect(await installation.lines("compose-up")).toEqual([
      // The two whose start waits for the claims (ADR 0136 §2) start again with the overlay too.
      "backup-job object-storage api audit",
    ]);
    // Object storage's image runs as its own user, uid 1000, which must read the file: SeaweedFS
    // stops at start when it can't (CI's real run, before this was so).
    const owned = await installation.run(
      `${STEP_STUBS}\nrm "$WORK/etc/backup/storage/identities.json"\nchown() { printf "%s\\n" "$*" >>"$WORK/chowns"; }\nact_backup_job`,
    );
    expect(owned.code, owned.output).toBe(0);
    expect(await installation.lines("chowns")).toContain(
      `1000:1000 ${path.join(installation.work, "etc", "backup", "storage", "identities.json.next")}`,
    );

    // Made once: a re-run keeps the same identity.
    const again = await installation.run(`${STEP_STUBS}\nact_backup_job`);
    expect(again.code, again.output).toBe(0);
    expect(await installation.lines("etc/backup/credentials/storage/credentials")).toEqual(
      credentials,
    );
  });

  it("starts object storage with its command from compose.yaml exactly, plus the identities file", async () => {
    const installation = await prepared();
    expect((await installation.run(`${STEP_STUBS}\nact_backup_job`)).code).toBe(0);
    const overlay = parse((await installation.read("etc/backup-storage.yaml")) ?? "") as Overlay;
    const base = parse(
      await readFile(path.join(repositoryRoot, "deploy", "compose.yaml"), "utf8"),
    ) as Overlay;
    const storage = overlay.services["object-storage"];
    expect(storage?.command).toEqual([
      ...(base.services["object-storage"]?.command ?? []),
      "-s3.config=/run/ekklesia/backup/identities.json",
    ]);
    expect(storage?.labels?.["org.ekklesia.backup.storage-identity"]).toMatch(
      /^sha256:[0-9a-f]{64}$/u,
    );
    expect(storage?.volumes).toEqual([
      expect.objectContaining({
        type: "bind",
        source: path.join(installation.work, "etc", "backup", "storage", "identities.json"),
        target: "/run/ekklesia/backup/identities.json",
        read_only: true,
      }),
    ]);
    expect(await installation.mode("etc/backup-storage.yaml")).toBe("600");
  });

  it("defines the export as a hardened one-shot service with its credentials as a read-only file", async () => {
    const installation = await prepared();
    expect((await installation.run(`${STEP_STUBS}\nact_backup_job`)).code).toBe(0);
    const text = (await installation.read("etc/backup-storage.yaml")) ?? "";
    const exporter = (parse(text) as Overlay).services["backup-export"];
    expect(exporter?.profiles).toEqual(["backup"]);
    expect(exporter?.read_only).toBe(true);
    expect(exporter?.cap_drop).toEqual(["ALL"]);
    expect(exporter?.security_opt).toContain("no-new-privileges:true");
    expect(exporter?.ports).toBeUndefined();
    expect(Object.keys(exporter?.networks ?? {})).toEqual(["storage"]);
    expect(exporter?.command).toEqual([
      "node",
      "core/dist/cli/storage-export.js",
      "--to",
      "/export",
    ]);
    expect(exporter?.environment).toEqual({
      NODE_EXTRA_CA_CERTS: "/run/ekklesia/tls/ca.crt",
      EKKLESIA_BACKUP_STORAGE_CREDENTIALS_FILE: "/run/ekklesia/backup/credentials",
      S3_ENDPOINT: "https://object-storage:8443",
      S3_REGION: "us-east-1",
      S3_FORCE_PATH_STYLE: "true",
      S3_BUCKET_PREFIX: "ekklesia-main",
    });
    expect(exporter?.volumes?.map(({ target, read_only }) => [target, read_only])).toEqual([
      ["/run/ekklesia/tls/ca.crt", true],
      ["/run/ekklesia/backup/credentials", true],
    ]);
    // No credential, the API's or the backup's, is in the overlay itself.
    const credentials = await installation.lines("etc/backup/credentials/storage/credentials");
    for (const secret of [...credentials, "api-access-key", "api-secret-key-must-not-be-copied"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("copies restic's binary out of the pinned image once, with the image and the binary's digest", async () => {
    const installation = await prepared();
    expect((await installation.run(`${STEP_STUBS}\nact_backup_job`)).code).toBe(0);
    expect(await installation.read("etc/backup/bin/restic")).toBe(
      '#!/bin/sh\necho "restic 0.20.0"\n',
    );
    expect(await installation.mode("etc/backup/bin/restic")).toBe("755");
    const image = /image: (restic\/restic:[^\s]+@sha256:[0-9a-f]{64})/u.exec(
      await readFile(path.join(repositoryRoot, "deploy", "compose.backup.yaml"), "utf8"),
    )?.[1];
    expect(await installation.read("etc/backup/bin/restic.source")).toMatch(
      new RegExp(`^${image?.replaceAll(".", "\\.")} sha256:[0-9a-f]{64}\\n$`, "u"),
    );
    const creates = async () =>
      (await installation.lines("docker-calls")).filter((call) => call.startsWith("create"));
    expect(await creates()).toHaveLength(1);
    expect((await creates())[0]).toContain(image);
    // Verified again without copying it again; a changed binary is copied again.
    expect((await installation.run(`${STEP_STUBS}\nact_backup_job`)).code).toBe(0);
    expect(await creates()).toHaveLength(1);
    await writeFile(path.join(installation.work, "etc", "backup", "bin", "restic"), "tampered\n");
    expect((await installation.run(`${STEP_STUBS}\nact_backup_job`)).code).toBe(0);
    expect(await creates()).toHaveLength(2);
    expect(await installation.read("etc/backup/bin/restic")).toContain("restic 0.20.0");
  });

  it("is verified only with everything in place and object storage running with the identity", async () => {
    const installation = await prepared();
    expect((await installation.run(`${STEP_STUBS}\nact_backup_job`)).code).toBe(0);
    const label =
      'printf "%s" "$(backup_identities_content | digest_of)" >"$WORK/fake/storage-label"';
    const inspect =
      'docker() { if [[ "$1" == inspect ]]; then cat "$WORK/fake/storage-label"; else command docker "$@"; fi; }';
    const verified = await installation.run(
      `${STEP_STUBS}\n${inspect}\n${label}\nverify_backup_job && echo VERIFIED`,
    );
    expect(verified.output, verified.output).toContain("VERIFIED");
    // Object storage still running from before the identity: not verified.
    const stale = await installation.run(
      `${STEP_STUBS}\n${inspect}\nprintf old >"$WORK/fake/storage-label"\nverify_backup_job || echo NOT-VERIFIED`,
    );
    expect(stale.output).toContain("NOT-VERIFIED");
    // A changed overlay: not verified.
    await writeFile(path.join(installation.work, "etc", "backup-storage.yaml"), "services: {}\n");
    const changed = await installation.run(
      `${STEP_STUBS}\n${inspect}\n${label}\nverify_backup_job || echo NOT-VERIFIED`,
    );
    expect(changed.output).toContain("NOT-VERIFIED");
  });

  it("makes nothing, and leaves object storage as it is, while backups are configured later", async () => {
    const installation = await prepared();
    const result = await installation.run(
      `${STEP_STUBS}\nact_backup_job && verify_backup_job && echo VERIFIED`,
      { answers: { BACKUP_SHARE: "later" } },
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("VERIFIED");
    expect(await installation.exists("etc/backup-storage.yaml")).toBe(false);
    expect(await installation.exists("etc/backup/credentials/storage")).toBe(false);
    expect(await installation.exists("compose-up")).toBe(false);
  });
});
