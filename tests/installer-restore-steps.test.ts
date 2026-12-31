import { execFile } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import {
  INSTALLATION,
  Installation,
  removeScratch,
  repositoryRoot,
} from "./backup-test-support.js";

/**
 * A proof or takeover restore's steps 1 to 6 (ADR 0102 §15; slice S8-2b), each of the installer's own
 * functions run with Docker, Compose and restic stubbed: the run's files restored with R and counted;
 * the run's configuration restored, never generated (its credentials and trust kept, only what this
 * host's answers decide set again, the storage verifications voided, #101); the run's own composition,
 * modules and first use, refused when the answers or this checkout differ; the dump streamed into an
 * empty database as the owner role between two provisionings; the objects imported as the
 * installation's own identity, from a file the image's user alone reads; an empty migration plan; and
 * a restore continued only in its mode, from its run, while install and configure refuse the instance.
 * The real share, restic, PostgreSQL and object storage are in scripts/test-backup-share-host.sh.
 */

afterAll(removeScratch);

const RUN = "20261207T023005Z-3c3c3c3c";
const FILES = "3c3c3c3c".padEnd(64, "2");
const DATABASE = "3c3c3c3c".padEnd(64, "1");
const REVISION = "0123456789abcdef0123456789abcdef01234567";
const R = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGH";
const STORAGE_SECRET = "Storage-Secret-4f9c2e";
const RUNTIME_PASSWORD = "Runtime-Passw0rd-71";

/** The new instance, `restored`, its run chosen; and `install` without -o and -g, as a test may. */
const TARGET = [
  'instance=restored; project=ekklesia-restored; etc_directory="$WORK/new/etc/restored"',
  'state_directory="$WORK/new/state/restored"; restore_mode=proof',
  `restore_chosen[run]=${RUN}; restore_chosen[files]=${FILES}; restore_chosen[database]=${DATABASE}`,
  `restore_chosen[installation]=${INSTALLATION}; restore_r=${R}; answers[RESTORE_COMPUTER]=church-server`,
  'install() { local a=(); while (($#)); do case "$1" in -o | -g) shift 2 ;; *) a+=("$1"); shift ;; esac; done; command install "${a[@]}"; }',
  // chown is a no-op here (backup-test-support.ts), so what it would have given root reads as root's,
  // whoever runs the test: CI runs it as an ordinary user.
  'stat() { if [[ "$1 $2" == "-c %U %a" ]]; then command stat -c "root %a" "${@:3}"; else command stat "$@"; fi; }',
  'mkdir -p "$etc_directory" "$state_directory/steps" "$state_directory/logs" "$state_directory/modules"',
].join("\n");

const HOST_ANSWERS = {
  HOSTNAME: "proof.example.org",
  STORAGE_HOSTNAME: "storage.proof.example.org",
  ORIGINS: "same",
  PROXY: "none",
  BACKUP_SHARE: "later",
};

const STAGED = "state-root/.restore/restored.files/backup";

const execFileAsync = promisify(execFile);

/** A real Ed25519 CA in <directory>: ca.key, and ca.crt self-signed as <name>, as init-tls.sh makes one. */
async function makeCa(directory: string, name: string): Promise<void> {
  const key = path.join(directory, "ca.key");
  await execFileAsync("openssl", ["genpkey", "-algorithm", "ed25519", "-out", key]);
  await execFileAsync("openssl", [
    "req",
    "-x509",
    "-new",
    "-key",
    key,
    "-subj",
    `/CN=${name}`,
    "-days",
    "30",
    "-out",
    path.join(directory, "ca.crt"),
  ]);
}

/** The SHA-256 of a certificate's public key, as the installer's public_key_identity prints it. */
function caIdentity(certificate: string | undefined): string {
  const der = new X509Certificate(certificate ?? "").publicKey.export({
    format: "der",
    type: "spki",
  });
  return createHash("sha256").update(der).digest("hex");
}

/** What the run's files part holds, as restic restored it: configuration, module storage, objects. */
async function staged(
  installation: Installation,
  options: { damagedTrust?: boolean; modules?: string; firstUse?: boolean; realCa?: boolean } = {},
): Promise<void> {
  const etc = path.join(installation.work, STAGED, "configuration", "etc");
  for (const directory of ["env", "tls"]) {
    await mkdir(path.join(etc, directory), { recursive: true });
  }
  const env: Record<string, string[]> = {
    ekklesia: [
      `DATABASE_URL=postgres://ekklesia_runtime:${RUNTIME_PASSWORD}@postgres:5432/ekklesia?sslmode=verify-full`,
      "EKKLESIA_IDENTITY_SECRET=Identity-Secret-0a1b",
      "S3_ENDPOINT=https://object-storage:8333",
      "S3_REGION=us-east-1",
      "S3_FORCE_PATH_STYLE=true",
      "S3_BUCKET_PREFIX=ekklesia",
      "S3_ACCESS_KEY=Storage-Access-77",
      `S3_SECRET_KEY=${STORAGE_SECRET}`,
      'EKKLESIA_DATABASE_CA="the old CA"',
      "EKKLESIA_IDENTITY_BASE_URL=https://ekklesia.example.org",
      "EKKLESIA_IDENTITY_TRUSTED_ORIGINS=https://dashboard.example.org",
      "EKKLESIA_DASHBOARD_ORIGIN=https://dashboard.example.org",
      "S3_DELIVERY_ENDPOINT=https://storage.example.org",
      "EKKLESIA_PASSWORD_BREACH_CHECK=off",
      // Held elsewhere too: a compromise recovery restores them as the run had them.
      "EKKLESIA_SMTP_PASSWORD=Relay-Passw0rd",
      "EKKLESIA_MODULE_SECRET__EXAMPLE__TOKEN=Module-Token-5",
    ],
    audit: [
      "EKKLESIA_SEALER_DATABASE_URL=postgres://ekklesia_sealer:Sealer-1@postgres:5432/ekklesia",
    ],
    backup: [
      "EKKLESIA_BACKUP_DATABASE_URL=postgres://ekklesia_backup:Backup-1@postgres:5432/ekklesia",
    ],
    migrations: [
      "EKKLESIA_MIGRATION_DATABASE_URL=postgres://ekklesia_owner:Owner-1@postgres:5432/ekklesia?sslmode=verify-full",
    ],
    "module-database": [`EKKLESIA_MODULE_DATABASE_SECRET=${"3c".repeat(32)}`],
    // Removed once the cluster was initialized: never in a backup.
    postgres: ["POSTGRES_USER=postgres", "POSTGRES_DB=postgres"],
    "object-storage": [
      "AWS_ACCESS_KEY_ID=Storage-Access-77",
      `AWS_SECRET_ACCESS_KEY=${STORAGE_SECRET}`,
    ],
  };
  for (const [name, lines] of Object.entries(env)) {
    await writeFile(path.join(etc, "env", `${name}.env`), `${lines.join("\n")}\n`);
  }
  await writeFile(
    path.join(etc, "tls", "ca.crt"),
    `-----BEGIN CERTIFICATE-----\nTHE-RUN-CA${options.damagedTrust === true ? " DAMAGED" : ""}\n-----END CERTIFICATE-----\n`,
  );
  if (options.realCa === true) {
    // A real CA, its certificate and key, where a compromise recovery tells the new one from it.
    await makeCa(path.join(etc, "tls"), "THE-RUN-CA");
  } else {
    await writeFile(path.join(etc, "tls", "ca.key"), "ca.key\n");
  }
  for (const file of ["postgres.crt", "postgres.key", "object-storage.crt", "object-storage.key"]) {
    await writeFile(path.join(etc, "tls", file), `${file}\n`);
  }
  await writeFile(path.join(etc, "composition"), `kind=development\nrevision=${REVISION}\n`);
  await writeFile(path.join(etc, "modules"), options.modules ?? "selection=0\n");
  if (options.firstUse !== false) {
    await writeFile(
      path.join(etc, "first-use"),
      "owner-email=owner@example.org\npassword-breach-check=off\n",
    );
  }
  await writeFile(
    path.join(etc, "storage-encryption.verifications"),
    `${["data", "recorded", INSTALLATION, "sha256:old-host", "disk:sda", "2026-01-01T00:00:00Z", "A. Operator", "Encrypted in the hypervisor"].join("\t")}\n`,
  );
  await mkdir(path.join(installation.work, STAGED, "modules", "example"), { recursive: true });
  await writeFile(
    path.join(installation.work, STAGED, "modules", "example", "ekklesia.package.json"),
    "{}\n",
  );
  await mkdir(path.join(installation.work, STAGED, "objects", "objects"), { recursive: true });
  await writeFile(
    path.join(installation.work, STAGED, "objects", "buckets.json"),
    '["ekklesia-files"]\n',
  );
}

// The run's CA and server certificates, whole unless the CA says otherwise. What restore_trust_whole
// asks of them is the next test's; the real certificates are the host test's.
const TRUST = `restore_trust_whole() { [[ -f "$etc_directory/tls/ca.crt" && -f "$etc_directory/tls/postgres.key" ]] && ! grep -q DAMAGED "$etc_directory/tls/ca.crt"; }`;

/**
 * A compromise recovery's (S12-5b): its T, and init-tls.sh stood in for by one that makes a new CA (a
 * real one, by openssl) and server certificates where they are missing, as the real one does, and
 * notes each run; gen-secrets.sh is the real one. Its runs stage the run's real CA (realCa).
 */
const COMPROMISE = [
  "restore_compromised_from=2026-12-10T08:30:00Z",
  'scripts_directory="$WORK/scripts"; mkdir -p "$scripts_directory"',
  'cp "$checkout/deploy/scripts/gen-secrets.sh" "$scripts_directory/gen-secrets.sh"',
  `cat >"$scripts_directory/init-tls.sh" <<'STUB'
echo made >>"$WORK/init-tls.runs"
[ -e "$1/ca.key" ] || openssl genpkey -algorithm ed25519 -out "$1/ca.key" 2>/dev/null
[ -e "$1/ca.crt" ] || openssl req -x509 -new -key "$1/ca.key" -subj /CN=A-NEW-CA -days 30 -out "$1/ca.crt" 2>/dev/null
for file in postgres.crt postgres.key object-storage.crt object-storage.key; do [ -e "$1/$file" ] || echo "new $file $$" >"$1/$file"; done
STUB`,
].join("\n");

/** Each credential the installer generates (GENERATED_CREDENTIALS), by file and key. */
const GENERATED: readonly (readonly [string, string])[] = [
  ["ekklesia", "DATABASE_URL"],
  ["ekklesia", "EKKLESIA_IDENTITY_SECRET"],
  ["ekklesia", "S3_ACCESS_KEY"],
  ["ekklesia", "S3_SECRET_KEY"],
  ["audit", "EKKLESIA_SEALER_DATABASE_URL"],
  ["backup", "EKKLESIA_BACKUP_DATABASE_URL"],
  ["migrations", "EKKLESIA_MIGRATION_DATABASE_URL"],
  ["module-database", "EKKLESIA_MODULE_DATABASE_SECRET"],
  ["object-storage", "AWS_ACCESS_KEY_ID"],
  ["object-storage", "AWS_SECRET_ACCESS_KEY"],
];

const ENV_NAMES = [
  "ekklesia",
  "audit",
  "backup",
  "migrations",
  "module-database",
  "postgres",
  "object-storage",
];

function parsed(text: string): Record<string, string> {
  return Object.fromEntries(
    text
      .split("\n")
      .filter((line) => /^[A-Z][A-Z0-9_]*=/u.test(line))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  );
}

async function envFiles(
  installation: Installation,
  directory: string,
): Promise<Record<string, Record<string, string>>> {
  const files: Record<string, Record<string, string>> = {};
  for (const name of ENV_NAMES) {
    files[name] = parsed((await installation.read(`${directory}/${name}.env`)) ?? "");
  }
  return files;
}

const runEnv = (installation: Installation) =>
  envFiles(installation, `${STAGED}/configuration/etc/env`);
const restoredEnv = (installation: Installation) => envFiles(installation, "new/etc/restored/env");

async function restoredFiles(installation: Installation): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const name of ENV_NAMES) {
    files[name] = (await installation.read(`new/etc/restored/env/${name}.env`)) ?? "";
  }
  return files;
}

describe("restore: the run's configuration (step 1)", () => {
  it("restores the credentials and trust, sets only what this host decides, and voids the old storage's verifications", async () => {
    const installation = await Installation.create();
    await staged(installation);
    const result = await installation.run(
      [
        TARGET,
        TRUST,
        "act_restore_configuration && verify_restore_configuration && echo CONFIGURATION-VERIFIED",
      ].join("\n"),
      {
        answers: {
          ...HOST_ANSWERS,
          OWNER_EMAIL: "owner@example.org",
          PASSWORD_BREACH_CHECK: "off",
        },
      },
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("CONFIGURATION-VERIFIED");
    const ekklesia = (await installation.read("new/etc/restored/env/ekklesia.env")) ?? "";
    // Restored, never generated: the credentials match the dump's roles and the objects' identity.
    expect(ekklesia).toContain(
      `DATABASE_URL=postgres://ekklesia_runtime:${RUNTIME_PASSWORD}@postgres:5432/ekklesia?sslmode=verify-full\n`,
    );
    expect(ekklesia).toContain(`S3_SECRET_KEY=${STORAGE_SECRET}\n`);
    expect(ekklesia).toContain("EKKLESIA_IDENTITY_SECRET=Identity-Secret-0a1b\n");
    expect(ekklesia).toContain("S3_BUCKET_PREFIX=ekklesia\n");
    // This host's names, and the run's own CA as the database's.
    expect(ekklesia).toContain("EKKLESIA_IDENTITY_BASE_URL=https://proof.example.org\n");
    expect(ekklesia).toContain("EKKLESIA_IDENTITY_TRUSTED_ORIGINS=https://proof.example.org\n");
    expect(ekklesia).toContain("S3_DELIVERY_ENDPOINT=https://storage.proof.example.org\n");
    expect(ekklesia).toContain("THE-RUN-CA");
    expect(ekklesia).not.toContain("the old CA");
    expect(ekklesia).not.toContain("EKKLESIA_DASHBOARD_ORIGIN=");
    expect(ekklesia).not.toMatch(/https:\/\/(ekklesia|dashboard|storage)\.example\.org/u);
    // A new superuser password, for the new cluster alone.
    expect(await installation.read("new/etc/restored/env/postgres.env")).toMatch(
      /^POSTGRES_USER=postgres\nPOSTGRES_DB=postgres\nPOSTGRES_PASSWORD=[0-9a-f]{48}\n$/u,
    );
    expect(await installation.read("new/etc/restored/env/object-storage.env")).toBe(
      `AWS_ACCESS_KEY_ID=Storage-Access-77\nAWS_SECRET_ACCESS_KEY=${STORAGE_SECRET}\n`,
    );
    expect(await installation.mode("new/etc/restored/env")).toBe("700");
    expect(await installation.mode("new/etc/restored/env/ekklesia.env")).toBe("600");
    expect(await installation.exists("new/etc/restored/env.new")).toBe(false);
    expect(await installation.read("new/state/restored/steps/secrets.committed")).toMatch(
      /^staging=sha256:[0-9a-f]{64}\n$/u,
    );
    // The run's trust, composition and modules, byte for byte; its first use; its module storage.
    expect(await installation.read("new/etc/restored/tls/ca.crt")).toContain("THE-RUN-CA");
    expect(await installation.read("new/etc/restored/tls/ca.key")).toBe("ca.key\n");
    expect(await installation.read("new/etc/restored/composition")).toBe(
      `kind=development\nrevision=${REVISION}\n`,
    );
    expect(await installation.read("new/etc/restored/modules")).toBe("selection=0\n");
    expect(await installation.read("new/etc/restored/first-use")).toBe(
      "owner-email=owner@example.org\npassword-breach-check=off\n",
    );
    expect(
      await installation.exists("new/state/restored/modules/example/ekklesia.package.json"),
    ).toBe(true);
    // What was attested of the old host's storage, voided for good (#101).
    const verifications =
      (await installation.read("new/etc/restored/storage-encryption.verifications")) ?? "";
    expect(verifications.split("\t").slice(0, 3)).toEqual(["data", "void-restore", INSTALLATION]);
    // Nothing a restore does not restore: mail's settings, the signing key, the backup's credentials.
    expect(await installation.exists("new/etc/restored/audit-key/signing-key.pem")).toBe(false);
    expect(await installation.exists("new/etc/restored/backup")).toBe(false);
    expect(await installation.exists("new/state/restored/mail/mail.json")).toBe(false);
  });

  it("in a compromise recovery, makes every credential the installer generated new and a new CA, never the run's, keeps the rest, and voids the verifications as a recovery's (#101)", async () => {
    const installation = await Installation.create();
    await staged(installation, { realCa: true });
    const result = await installation.run(
      [
        TARGET,
        TRUST,
        COMPROMISE,
        "act_restore_configuration && verify_restore_configuration && echo CONFIGURATION-VERIFIED",
      ].join("\n"),
      {
        answers: {
          ...HOST_ANSWERS,
          OWNER_EMAIL: "owner@example.org",
          PASSWORD_BREACH_CHECK: "off",
        },
      },
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("CONFIGURATION-VERIFIED");
    const run = await runEnv(installation);
    const restored = await restoredEnv(installation);
    // Every credential the installer generated is new, and each pair still matches.
    for (const [file, key] of GENERATED) {
      expect(restored[file]?.[key], `${file} ${key}`).toMatch(/\S{16}/u);
      expect(restored[file]?.[key], `${file} ${key}`).not.toBe(run[file]?.[key]);
    }
    expect(restored["object-storage"]?.AWS_ACCESS_KEY_ID).toBe(restored.ekklesia?.S3_ACCESS_KEY);
    expect(restored["object-storage"]?.AWS_SECRET_ACCESS_KEY).toBe(
      restored.ekklesia?.S3_SECRET_KEY,
    );
    expect(restored.ekklesia?.DATABASE_URL).toMatch(
      /^postgresql:\/\/ekklesia_runtime:[0-9a-f]+@postgres:5432\/ekklesia$/u,
    );
    const files = Object.values(await restoredFiles(installation)).join("\n");
    for (const old of [
      RUNTIME_PASSWORD,
      STORAGE_SECRET,
      "Identity-Secret-0a1b",
      "Storage-Access-77",
      "Sealer-1",
      "Backup-1",
      "Owner-1",
    ]) {
      expect(files).not.toContain(old);
    }
    // What this host does not hold alone, and the settings, as the run had them; this host's names.
    expect(restored.ekklesia?.EKKLESIA_SMTP_PASSWORD).toBe("Relay-Passw0rd");
    expect(restored.ekklesia?.EKKLESIA_MODULE_SECRET__EXAMPLE__TOKEN).toBe("Module-Token-5");
    expect(restored.ekklesia?.S3_BUCKET_PREFIX).toBe("ekklesia");
    expect(restored.ekklesia?.EKKLESIA_IDENTITY_BASE_URL).toBe("https://proof.example.org");
    // A new CA, made here, named by the credentials; never the run's.
    const ca = (await installation.read("new/etc/restored/tls/ca.crt")) ?? "";
    expect(new X509Certificate(ca).subject).toBe("CN=A-NEW-CA");
    expect(caIdentity(ca)).not.toBe(
      caIdentity(await installation.read(`${STAGED}/configuration/etc/tls/ca.crt`)),
    );
    expect(await installation.read("new/etc/restored/tls/ca.key")).not.toBe(
      await installation.read(`${STAGED}/configuration/etc/tls/ca.key`),
    );
    const body = ca.split("\n")[1] ?? "";
    expect(body).toMatch(/^[A-Za-z0-9+/=]{16,}$/u);
    expect(restored.ekklesia?.EKKLESIA_DATABASE_CA).toContain(body);
    expect(restored.audit?.EKKLESIA_DATABASE_CA).toContain(body);
    expect(await installation.mode("new/etc/restored/tls")).toBe("700");
    expect(await installation.read("new/state/restored/steps/secrets.committed")).toMatch(
      /^staging=sha256:[0-9a-f]{64}\n$/u,
    );
    const verifications =
      (await installation.read("new/etc/restored/storage-encryption.verifications")) ?? "";
    expect(verifications.split("\t").slice(0, 3)).toEqual(["data", "void-recovery", INSTALLATION]);
  });

  it("in a compromise recovery, keeps the new set and CA once committed, and makes both again from nothing until then", async () => {
    const installation = await Installation.create();
    await staged(installation, { realCa: true });
    const answers = {
      ...HOST_ANSWERS,
      OWNER_EMAIL: "owner@example.org",
      PASSWORD_BREACH_CHECK: "off",
    };
    // Interrupted after the CA was made, before the credentials were committed.
    const first = await installation.run(
      [
        TARGET,
        TRUST,
        COMPROMISE,
        'printf "exit 1\\n" >"$scripts_directory/gen-secrets.sh"',
        "act_restore_configuration",
      ].join("\n"),
      { answers },
    );
    expect(first.code).toBe(1);
    expect(first.output).toContain("gen-secrets.sh failed; nothing more was restored.");
    expect(await installation.exists("new/etc/restored/env")).toBe(false);
    const abandoned = await installation.read("new/etc/restored/tls/ca.crt");
    expect(new X509Certificate(abandoned ?? "").subject).toBe("CN=A-NEW-CA");
    const second = await installation.run(
      [
        TARGET,
        TRUST,
        COMPROMISE,
        "act_restore_configuration && verify_restore_configuration && echo VERIFIED",
      ].join("\n"),
      { answers },
    );
    expect(second.code, second.output).toBe(0);
    const ca = await installation.read("new/etc/restored/tls/ca.crt");
    expect(caIdentity(ca)).not.toBe(caIdentity(abandoned));
    const committed = await restoredEnv(installation);
    // Committed: a third run keeps both, and makes neither again.
    const third = await installation.run(
      [
        TARGET,
        TRUST,
        COMPROMISE,
        "act_restore_configuration && verify_restore_configuration && echo VERIFIED",
      ].join("\n"),
      { answers },
    );
    expect(third.code, third.output).toBe(0);
    expect(await installation.read("new/etc/restored/tls/ca.crt")).toBe(ca);
    expect(await restoredEnv(installation)).toEqual(committed);
    expect(await installation.lines("init-tls.runs")).toHaveLength(2);
  });

  it("in a compromise recovery, refuses the run's own CA in place of a new one, and a credential the run held", async () => {
    const installation = await Installation.create();
    await staged(installation, { realCa: true });
    const answers = {
      ...HOST_ANSWERS,
      OWNER_EMAIL: "owner@example.org",
      PASSWORD_BREACH_CHECK: "off",
    };
    const run = await installation.run(
      [
        TARGET,
        TRUST,
        COMPROMISE,
        // An init-tls.sh that put the run's CA in place, as a copy would.
        `printf 'cp "$WORK/${STAGED}/configuration/etc/tls/"* "$1/"\\n' >"$scripts_directory/init-tls.sh"`,
        "act_restore_configuration",
      ].join("\n"),
      { answers },
    );
    expect(run.code).toBe(1);
    expect(run.output).toContain(
      "instance restored's new installation CA and server certificates are not whole, are run",
    );
    expect(await installation.exists("new/etc/restored/env")).toBe(false);
    const made = await installation.run(
      [
        TARGET,
        TRUST,
        COMPROMISE,
        "act_restore_configuration && verify_restore_configuration && echo VERIFIED",
        // One credential put back as the run held it.
        `old="$(env_get "$WORK/${STAGED}/configuration/etc/env/backup.env" EKKLESIA_BACKUP_DATABASE_URL)"`,
        'env_set EKKLESIA_BACKUP_DATABASE_URL "$old" <"$etc_directory/env/backup.env" >"$WORK/backup.env"',
        'cp "$WORK/backup.env" "$etc_directory/env/backup.env"',
        "verify_restore_configuration || echo NOT-VERIFIED",
      ].join("\n"),
      { answers },
    );
    expect(made.code, made.output).toBe(0);
    expect(made.output).toContain("VERIFIED");
    expect(made.output).toContain("NOT-VERIFIED");
  });

  it("in a compromise recovery, refuses a new CA it cannot tell from the run's, before the credentials and on resume", async () => {
    const installation = await Installation.create();
    await staged(installation, { realCa: true });
    const answers = {
      ...HOST_ANSWERS,
      OWNER_EMAIL: "owner@example.org",
      PASSWORD_BREACH_CHECK: "off",
    };
    const run = `"$WORK/${STAGED}/configuration/etc/tls"`;
    // The run's CA certificate cannot be read: nothing shows the new CA is another, so nothing is kept.
    const unread = await installation.run(
      [
        TARGET,
        TRUST,
        COMPROMISE,
        `echo THE-RUN-CA >${run}/ca.crt`,
        "act_restore_configuration",
      ].join("\n"),
      { answers },
    );
    expect(unread.code).toBe(1);
    expect(unread.output).toContain(
      "instance restored's new installation CA and server certificates are not whole, are run 20261207T023005Z-3c3c3c3c's own, or could not be told apart from the run's (its CA certificate, or its key, could not be read).",
    );
    expect(await installation.exists("new/etc/restored/env")).toBe(false);
    // A new certificate on the run's own key is the run's CA, whatever its bytes.
    await staged(installation, { realCa: true });
    const sameKey = await installation.run(
      [
        TARGET,
        TRUST,
        COMPROMISE,
        `printf 'cp ${run}/ca.key "$1/ca.key"; openssl req -x509 -new -key "$1/ca.key" -subj /CN=A-NEW-CA -days 30 -out "$1/ca.crt" 2>/dev/null; for f in postgres.crt postgres.key object-storage.crt object-storage.key; do echo "$f" >"$1/$f"; done\\n' >"$scripts_directory/init-tls.sh"`,
        "act_restore_configuration",
      ].join("\n"),
      { answers },
    );
    expect(sameKey.code).toBe(1);
    expect(sameKey.output).toContain("could not be told apart from the run's");
    expect(await installation.read("new/etc/restored/tls/ca.crt")).not.toBe(
      await installation.read(`${STAGED}/configuration/etc/tls/ca.crt`),
    );
    expect(await installation.exists("new/etc/restored/env")).toBe(false);
    // Resumed after the credentials were committed: the new CA is kept, and still told from the
    // run's, which must still read.
    await rm(path.join(installation.work, "new/etc/restored/tls"), {
      recursive: true,
      force: true,
    });
    await staged(installation, { realCa: true });
    const made = await installation.run(
      [
        TARGET,
        TRUST,
        COMPROMISE,
        "act_restore_configuration && verify_restore_configuration && echo VERIFIED",
      ].join("\n"),
      { answers },
    );
    expect(made.code, made.output).toBe(0);
    expect(made.output).toContain("VERIFIED");
    const resumed = await installation.run(
      [TARGET, TRUST, COMPROMISE, `rm -- ${run}/ca.crt`, "act_restore_configuration"].join("\n"),
      { answers },
    );
    expect(resumed.code).toBe(1);
    expect(resumed.output).toContain("could not be told apart from the run's");
  });

  it("in a compromise recovery, verifies only what reads on both sides: the run's CA and every credential, the run's and the new", async () => {
    const installation = await Installation.create();
    await staged(installation, { realCa: true });
    const answers = {
      ...HOST_ANSWERS,
      OWNER_EMAIL: "owner@example.org",
      PASSWORD_BREACH_CHECK: "off",
    };
    // Each change judged on the committed restore, as a resumed run's verification sees it, then
    // undone.
    const result = await installation.run(
      [
        TARGET,
        TRUST,
        COMPROMISE,
        "act_restore_configuration && verify_restore_configuration || exit 1",
        `run="$WORK/${STAGED}/configuration/etc"`,
        'judge() { cp -a "$run" "$WORK/run.saved"; cp -a "$etc_directory" "$WORK/etc.saved"',
        '  if (eval "$1"; verify_restore_configuration) >/dev/null 2>&1; then echo "verified: $1"; else echo "not verified: $1"; fi',
        '  rm -rf "$run" "$etc_directory"; mv "$WORK/run.saved" "$run"; mv "$WORK/etc.saved" "$etc_directory"; }',
        "judge :",
        'judge "rm -- \\$run/tls/ca.crt"',
        'judge "echo THE-RUN-CA >\\$run/tls/ca.crt"',
        'judge "rm -- \\$run/tls/ca.crt; mkdir \\$run/tls/ca.crt"',
        'judge "echo not-a-key >\\$run/tls/ca.key"',
        'judge "rm -- \\$run/tls/ca.key; mkdir \\$run/tls/ca.key"',
        'judge "rm -- \\$run/tls/ca.key"',
        'judge "openssl req -x509 -new -key \\$run/tls/ca.key -subj /CN=A-NEW-CA -days 30 -out \\$etc_directory/tls/ca.crt 2>/dev/null"',
        'judge "openssl req -x509 -new -key \\$run/tls/ca.key -subj /CN=A-NEW-CA -days 30 -out \\$etc_directory/tls/ca.crt 2>/dev/null; rm -- \\$run/tls/ca.key"',
        'judge "rm -- \\$run/env/backup.env"',
        'judge "rm -- \\$run/env/backup.env; mkdir \\$run/env/backup.env"',
        'judge "sed -i /^EKKLESIA_BACKUP_DATABASE_URL=/d \\$run/env/backup.env"',
        'judge "sed -i /^EKKLESIA_BACKUP_DATABASE_URL=/d \\$etc_directory/env/backup.env"',
        'judge "sed -i s/^S3_SECRET_KEY=.*/S3_SECRET_KEY=/ \\$run/env/ekklesia.env"',
      ].join("\n"),
      { answers },
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output.trim().split("\n")).toEqual([
      "verified: :",
      "not verified: rm -- $run/tls/ca.crt",
      "not verified: echo THE-RUN-CA >$run/tls/ca.crt",
      "not verified: rm -- $run/tls/ca.crt; mkdir $run/tls/ca.crt",
      "not verified: echo not-a-key >$run/tls/ca.key",
      "not verified: rm -- $run/tls/ca.key; mkdir $run/tls/ca.key",
      // A run that kept no CA key is told apart by its certificate alone.
      "verified: rm -- $run/tls/ca.key",
      "not verified: openssl req -x509 -new -key $run/tls/ca.key -subj /CN=A-NEW-CA -days 30 -out $etc_directory/tls/ca.crt 2>/dev/null",
      // The same, the run having kept no key: its certificate's public key is the new one's.
      "not verified: openssl req -x509 -new -key $run/tls/ca.key -subj /CN=A-NEW-CA -days 30 -out $etc_directory/tls/ca.crt 2>/dev/null; rm -- $run/tls/ca.key",
      "not verified: rm -- $run/env/backup.env",
      "not verified: rm -- $run/env/backup.env; mkdir $run/env/backup.env",
      "not verified: sed -i /^EKKLESIA_BACKUP_DATABASE_URL=/d $run/env/backup.env",
      "not verified: sed -i /^EKKLESIA_BACKUP_DATABASE_URL=/d $etc_directory/env/backup.env",
      "not verified: sed -i s/^S3_SECRET_KEY=.*/S3_SECRET_KEY=/ $run/env/ekklesia.env",
    ]);
  });

  it("stops before any credential when the run's trust is not whole, and never makes it again", async () => {
    const installation = await Installation.create();
    await staged(installation, { damagedTrust: true });
    const result = await installation.run([TARGET, TRUST, "act_restore_configuration"].join("\n"), {
      answers: HOST_ANSWERS,
    });
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `run ${RUN}'s installation CA and server certificates are not whole (a key is missing, or the CA does not verify them). Trust is never made again silently`,
    );
    expect(await installation.exists("new/etc/restored/tls/ca.crt")).toBe(false);
    expect(await installation.exists("new/etc/restored/env")).toBe(false);
  });

  it("takes the run's trust as whole only when a CA in it signed both certificates, each with its own key, owned for its service", async () => {
    // server-certificate.sh's answers (its own tests are installer-certificates.test.ts), stubbed: a
    // certificate only due on this host is renewed from the run's CA; anything else is not whole.
    const installation = await Installation.create();
    const result = await installation.run(
      [
        TARGET,
        'mkdir -p "$etc_directory/tls"; : >"$etc_directory/tls/ca.crt"',
        'damaged_material() { printf "%s" "${DAMAGED-}"; }',
        'leaf_check() { local v="LEAF_${1//-/_}"; printf "%s - -\\n" "${!v-valid ok}"; }',
        'stat() { case "${*: -1}" in *postgres.key) echo "${POSTGRES_OWNER:-70 600}" ;; *object-storage.key) echo "${STORAGE_OWNER:-1000 600}" ;; *) command stat "$@" ;; esac; }',
        'judge() { if (eval "$1"; restore_trust_whole); then echo "whole: $1"; else echo "not whole: $1"; fi; }',
        "judge :",
        ...["names", "expired", "last-third", "beyond-authority", "issuer"].map(
          (reason) => `judge "LEAF_object_storage='due ${reason}'"`,
        ),
        `judge "LEAF_postgres='due names'; LEAF_object_storage='due expired'"`,
        ...[
          "due untrusted",
          "due key-mismatch",
          "damaged missing-key",
          "damaged unreadable-certificate",
          "",
        ].map((answer) => `judge "LEAF_postgres='${answer}'"`),
        `judge "DAMAGED='the installation CA is damaged'"`,
        `judge "POSTGRES_OWNER='0 600'"`,
        `judge "STORAGE_OWNER='1000 644'"`,
        'judge "rm -- \\"\\$etc_directory/tls/ca.crt\\""',
      ].join("\n"),
      { answers: HOST_ANSWERS },
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output.trim().split("\n")).toEqual([
      "whole: :",
      "whole: LEAF_object_storage='due names'",
      "whole: LEAF_object_storage='due expired'",
      "whole: LEAF_object_storage='due last-third'",
      "whole: LEAF_object_storage='due beyond-authority'",
      "whole: LEAF_object_storage='due issuer'",
      "whole: LEAF_postgres='due names'; LEAF_object_storage='due expired'",
      "not whole: LEAF_postgres='due untrusted'",
      "not whole: LEAF_postgres='due key-mismatch'",
      "not whole: LEAF_postgres='damaged missing-key'",
      "not whole: LEAF_postgres='damaged unreadable-certificate'",
      "not whole: LEAF_postgres=''",
      "not whole: DAMAGED='the installation CA is damaged'",
      "not whole: POSTGRES_OWNER='0 600'",
      "not whole: STORAGE_OWNER='1000 644'",
      'not whole: rm -- "$etc_directory/tls/ca.crt"',
    ]);
  });

  it("copies module storage again when an interrupted step left part of it", async () => {
    const installation = await Installation.create();
    await staged(installation);
    await mkdir(path.join(installation.work, "new/state/restored/modules/half-copied"), {
      recursive: true,
    });
    const result = await installation.run(
      [TARGET, TRUST, 'act_restore_configuration && ls -A "$state_directory/modules"'].join("\n"),
      {
        answers: {
          ...HOST_ANSWERS,
          OWNER_EMAIL: "owner@example.org",
          PASSWORD_BREACH_CHECK: "off",
        },
      },
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output.trim().split("\n").at(-1)).toBe("example");
  });
});

describe("restore: the run's own composition, modules and first use", () => {
  // Everything an install run's preparation checks that is not the run's: stubbed here.
  const PREPARE = [
    `preflight() { source_revision=\${CHECKOUT:-${REVISION}}; }`,
    'for name in resolve_first_use resolve_network_answers resolve_backup_answers add_backup_overlay refuse_used_hostnames verify_composition resolve_modules refuse_foreign_directories refuse_foreign_resources refuse_interrupted_configure; do eval "$name() { :; }"; done',
    'restore_prepare && echo "PREPARED ${answers[COMPOSITION]} ${answers[OWNER_EMAIL]} $install_id $image_tag"',
  ].join("\n");

  it("takes the run's composition, installation, modules and first use as the answers", async () => {
    const installation = await Installation.create();
    await staged(installation);
    const result = await installation.run([TARGET, PREPARE].join("\n"), { answers: HOST_ANSWERS });
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      `PREPARED development owner@example.org ${INSTALLATION} ekklesia-restored:development-0f3c2a1b`,
    );
  });

  it("refuses answers that differ from the run's, and a checkout of another composition", async () => {
    for (const [answers, settings, expected] of [
      [{ COMPOSITION: "release" }, "", `COMPOSITION differs from run ${RUN}'s composition`],
      [
        { OWNER_EMAIL: "someone@example.org" },
        "",
        `OWNER_EMAIL differs from run ${RUN}'s initial owner`,
      ],
      [
        { MODULE_1: "example 1.0.0 any https://github.com/example/module 0000" },
        "",
        `MODULE_1 names a module run ${RUN} does not have`,
      ],
      [
        { HOSTNAME: "ekklesia.example.org" },
        "",
        "a proof restore never uses the live installation's host names",
      ],
      [
        {},
        "CHECKOUT=fedcba9876543210fedcba9876543210fedcba98",
        `run ${RUN} was made by a development build of commit ${REVISION}, and this installer's checkout is`,
      ],
    ] as const) {
      const installation = await Installation.create();
      await staged(installation);
      const result = await installation.run([TARGET, settings, PREPARE].join("\n"), {
        answers: { ...HOST_ANSWERS, ...answers },
      });
      expect(result.code, expected).toBe(1);
      expect(result.output).toContain(expected);
      expect(result.output).not.toContain("PREPARED");
    }
  });

  it("keeps where a public installation was opened from, for the run that takes it over (ADR 0160 §3)", async () => {
    const LIVE = { HOSTNAME: "ekklesia.example.org", STORAGE_HOSTNAME: "storage.example.org" };
    const NAMES = "ekklesia.example.org storage.example.org";
    for (const [mode, proxy, isPrivate, kept] of [
      ["takeover", "tunnel", "no", NAMES],
      ["takeover", "caddy", "no", NAMES],
      ["takeover", "caddy", "yes", ""],
      ["takeover", "none", "no", ""],
      // It never leaves isolation.
      ["proof", "tunnel", "no", ""],
    ] as const) {
      const installation = await Installation.create();
      await staged(installation);
      await writeFile(
        path.join(installation.work, STAGED, "configuration", "etc", "network"),
        `proxy=${proxy}\nprivate=${isPrivate}\nhostnames=${NAMES}\n`,
      );
      const result = await installation.run(
        [
          TARGET,
          `restore_mode=${mode}`,
          PREPARE,
          "write_restore_record in-progress",
          // Kept by every later record, as the one of the install run that takes it over.
          "restore_public_names=; write_restore_record verified",
          'echo "KEPT $(recorded_restore public-names)."',
        ].join("\n"),
        { answers: { ...HOST_ANSWERS, ...(mode === "proof" ? {} : LIVE) } },
      );
      expect(result.code, result.output).toBe(0);
      expect(result.output).toContain(`KEPT ${kept}.\n`);
    }
  });

  it("refuses a run without a record of its modules", async () => {
    const installation = await Installation.create();
    await staged(installation);
    await rm(path.join(installation.work, STAGED, "configuration", "etc", "modules"));
    const result = await installation.run([TARGET, PREPARE].join("\n"), { answers: HOST_ANSWERS });
    expect(result.code).toBe(1);
    expect(result.output).toContain(`run ${RUN}'s configuration holds no record of its modules`);
  });

  it("publishes nothing and backs up nothing", async () => {
    for (const [answers, expected] of [
      [{ PROXY: "existing" }, "a restore publishes nothing (PROXY=none)"],
      [
        { BACKUP_SHARE: "//nas.example.org/backups" },
        "a restore sets up no backups (BACKUP_SHARE=later)",
      ],
    ] as const) {
      const installation = await Installation.create();
      const result = await installation.run(
        [TARGET, "restore_host_answers && echo ANSWERED"].join("\n"),
        {
          answers: { ...HOST_ANSWERS, ...answers },
        },
      );
      expect(result.code, expected).toBe(1);
      expect(result.output).toContain(expected);
    }
    const installation = await Installation.create();
    const result = await installation.run(
      [
        TARGET,
        'unset "answers[PROXY]" "answers[BACKUP_SHARE]"',
        'restore_host_answers && echo "ANSWERED ${answers[PROXY]} ${answers[BACKUP_SHARE]}"',
      ].join("\n"),
      { answers: HOST_ANSWERS },
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("ANSWERED none later");
  });
});

describe("restore: the run's files (step 1)", () => {
  /** restic's `restore` into /target, writing these files under backup/. */
  const RESTIC = (files: string[]): string =>
    [
      "docker() {",
      '  printf "%s\\n" "$*" >>"$WORK/docker-calls"; cat >>"$WORK/keys"',
      '  local target; target="$(printf "%s\\n" "$*" | sed -n "s/.*--volume \\([^ ]*\\):\\/target .*/\\1/p")"',
      '  [[ -n "$target" ]] || return 9',
      ...files.map(
        (file) =>
          `  mkdir -p "$target/backup/$(dirname ${file})"; echo x >"$target/backup/${file}"`,
      ),
      "}",
      `restore_chosen[files-count]=${files.length}`,
    ].join("\n");
  const PARTS = [
    "configuration/etc/composition",
    "modules/example/ekklesia.package.json",
    "objects/buckets.json",
  ];

  it("restores them with R alone, every file verified, as many as the manifest counted", async () => {
    const installation = await Installation.create();
    await mkdir(path.join(installation.work, "state-root/.restore/restored.files/left-behind"), {
      recursive: true,
    });
    const result = await installation.run(
      [TARGET, RESTIC(PARTS), "restore_stage_files && echo STAGED"].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("STAGED");
    expect(result.output).toContain("an interrupted restore left");
    // Its image is on the disk before.
    const [looks, pulls, call] = (await installation.lines("docker-calls")).filter(
      (line) => !line.startsWith("info "),
    );
    expect(`${looks} ${pulls}`).toMatch(
      /^image inspect restic\/restic:\S+ pull restic\/restic:\S+$/u,
    );
    expect(call).toMatch(
      /^run --rm -i --pull missing --network none --read-only --cap-drop ALL --cap-add CHOWN --cap-add FOWNER --cap-add DAC_OVERRIDE --volume \S+\/state-root\/\.restore\/restored\.files:\/target --security-opt no-new-privileges /u,
    );
    expect(call).toContain(
      "/state-root/.restore/restored/ekklesia-backups/church-server/ekklesia:/repository:ro restic/restic:",
    );
    expect(call).toContain(
      `--no-lock --no-cache --password-file /dev/stdin --repo /repository restore ${FILES} --target /target --verify`,
    );
    expect(call).not.toContain(R);
    expect(await installation.read("keys")).toBe(R);
    expect(await installation.exists("state-root/.restore/restored.files/left-behind")).toBe(false);
    expect(await installation.exists("state-root/.restore/restored.files.log")).toBe(false);
  });

  it("says why restic could not read them, which it says first", async () => {
    const installation = await Installation.create();
    const damaged =
      "ignoring error for /backup/configuration/a: decrypting blob <data/528c4fde> from pack 197d20b6 failed: ciphertext verification failed";
    const said = [
      "restoring snapshot 087a6398 of [/backup] to /target",
      damaged,
      ...["a", "b"].map(
        (name) => `ignoring error for /backup/${name}: lchown /target/${name}: no such file`,
      ),
      "Summary: Restored 51 / 52 files/dirs (94.156 KiB / 100.897 KiB) in 0:00",
      "Fatal: There were 3 errors",
    ];
    const result = await installation.run(
      [
        TARGET,
        `docker() { cat >/dev/null; printf '%s\\n' ${said.map((line) => `'${line}'`).join(" ")}; return 1; }`,
        "restore_stage_files",
      ].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(`    ${damaged}\n`);
    expect(result.output).toContain("    Fatal: There were 3 errors\n");
    expect(result.output).not.toContain("Summary");
    expect(result.output).toContain(`run ${RUN}'s files could not be restored and verified`);
  });

  it("refuses a files part that holds another number of files than its manifest counted", async () => {
    const installation = await Installation.create();
    const result = await installation.run(
      [TARGET, RESTIC(PARTS), "restore_chosen[files-count]=4", "restore_stage_files"].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `run ${RUN}'s files part restored 3 files, not the 4 its manifest counted.`,
    );
  });
});

describe("restore: the database and the objects (§15 steps 1 to 4)", () => {
  // restore-database.sh, stubbed: what it is given, and the mark its transaction records (its own
  // behaviour against the pinned PostgreSQL is the host test's); database-state.sh's facts from that.
  const COMPOSE = [
    "restore_database_script() {",
    '  cat >"$WORK/restored-dump"; printf "%s\\n" "$*" >>"$WORK/restore-calls"',
    '  [[ -z "${PG_RESTORE_FAILS-}" ]] || return 1',
    '  [[ -n "${NO_MARK-}" ]] || printf "%s\\n" "$3" >"$WORK/mark"',
    "}",
    'restore_restic() { printf "%s\\n" "$*" >"$WORK/restic-call"; printf "the dump\\n"; }',
    'act_provision() { echo PROVISIONED >>"$WORK/provisioned"; }',
    "verify_provision() { :; }",
    'database_state() { case "$1" in tables) echo "${TABLES:-0}" ;; restore-mark) cat "$WORK/mark" 2>/dev/null || echo "${MARK:-none}" ;; *) return 1 ;; esac; }',
  ].join("\n");
  const MARK = `ekklesia-restore:${RUN}:${DATABASE}`;

  async function withOwner(installation: Installation): Promise<void> {
    const env = path.join(installation.work, "new/etc/restored/env");
    await mkdir(env, { recursive: true });
    await writeFile(
      path.join(env, "migrations.env"),
      "EKKLESIA_MIGRATION_DATABASE_URL=postgres://ekklesia_owner:Owner-1@postgres:5432/ekklesia?sslmode=verify-full\n",
    );
  }

  it("streams the run's dump into the empty database as the owner role, in one transaction that records it, between two provisionings", async () => {
    const installation = await Installation.create();
    await staged(installation);
    await withOwner(installation);
    let result = await installation.run(
      [
        TARGET,
        COMPOSE,
        "verify_restore_database || echo UNVERIFIED",
        "act_restore_database && verify_restore_database && echo VERIFIED",
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("UNVERIFIED");
    expect(result.output).toContain("VERIFIED");
    expect(await installation.read("restic-call")).toBe(
      `${R} church-server dump ${DATABASE} /database.dump\n`,
    );
    expect(await installation.lines("restore-calls")).toEqual([`ekklesia_owner ekklesia ${MARK}`]);
    expect(await installation.read("restored-dump")).toBe("the dump\n");
    expect(await installation.lines("provisioned")).toEqual(["PROVISIONED"]);

    // Continued: the database itself says the dump is in, so only the roles are provisioned again.
    result = await installation.run(
      [TARGET, COMPOSE, "act_restore_database && echo RESTORED"].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      `Run ${RUN}'s dump is in the database already: its transaction committed before the restore was interrupted, so it is not restored again.`,
    );
    expect(await installation.lines("restore-calls")).toHaveLength(1);
    expect(await installation.lines("provisioned")).toEqual(["PROVISIONED", "PROVISIONED"]);
  });

  it("continues a restore interrupted just after the dump's transaction committed, without restoring it again", async () => {
    const installation = await Installation.create();
    await staged(installation);
    await withOwner(installation);
    let result = await installation.run(
      [
        TARGET,
        COMPOSE,
        "export EKKLESIA_INSTALL_FAULT=restore-database:committed",
        "act_restore_database",
      ].join("\n"),
    );
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("fault injected at restore-database:committed");
    expect(await installation.read("mark")).toBe(`${MARK}\n`);
    expect(await installation.read("provisioned")).toBeUndefined();
    result = await installation.run(
      [TARGET, COMPOSE, "act_restore_database && verify_restore_database && echo VERIFIED"].join(
        "\n",
      ),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("is in the database already");
    expect(result.output).toContain("VERIFIED");
    expect(await installation.lines("restore-calls")).toHaveLength(1);
    expect(await installation.lines("provisioned")).toEqual(["PROVISIONED"]);
  });

  it("never restores into a database that holds tables it did not commit, or takes a dump it cannot see committed", async () => {
    for (const [settings, expected] of [
      [
        "TABLES=5",
        "the new installation's database already holds 5 tables, which the restore did not put there",
      ],
      [
        "TABLES=5 MARK=other",
        "the new installation's database already holds 5 tables, which the restore did not put there",
      ],
      [
        `TABLES=5 MARK=ekklesia-restore:${RUN}:${FILES}`,
        "the new installation's database already holds 5 tables, which the restore did not put there",
      ],
      [
        "PG_RESTORE_FAILS=1",
        "could not be restored as the owner role; its one transaction left the database empty",
      ],
      [
        "NO_MARK=1",
        `run ${RUN}'s dump was restored, but the database does not record its transaction as committed`,
      ],
    ] as const) {
      const installation = await Installation.create();
      await withOwner(installation);
      const result = await installation.run(
        [TARGET, COMPOSE, `export ${settings}`, "act_restore_database"].join("\n"),
      );
      expect(result.code, settings).toBe(1);
      expect(result.output, settings).toContain(expected);
      expect(await installation.read("provisioned"), settings).toBeUndefined();
      const verified = await installation.run(
        [TARGET, COMPOSE, `export ${settings}`, "verify_restore_database"].join("\n"),
      );
      expect(verified.code, settings).toBe(1);
    }
  });

  const IMPORT = [
    "docker() {",
    '  printf "%s\\n" "$*" >>"$WORK/docker-calls"',
    '  local file; file="$(printf "%s\\n" "$*" | sed -n "s/.*--volume \\([^ ]*\\):\\/run\\/ekklesia\\/restore\\/credentials:ro .*/\\1/p")"',
    '  cp "$file" "$WORK/credentials-seen"; stat -c "%a" "$file" >"$WORK/credentials-mode"',
    '  if [[ "$*" == *" --from /import --check" ]]; then',
    '    echo "Object storage holds exactly the backup\'s 3 objects (35 bytes) in 1 buckets."',
    '    if [[ -n "${CHECK_FAILS_ONCE-}" && ! -e "$WORK/check-failed" ]]; then : >"$WORK/check-failed"; return 1; fi',
    '    [[ -z "${CHECK_FAILS-}" ]]; return',
    "  fi",
    '  echo "Imported 3 objects in 1 bucket."; [[ -z "${IMPORT_FAILS-}" ]]',
    "}",
    'chown() { printf "%s\\n" "$*" >>"$WORK/chowned"; }',
    'image_tag="ekklesia-restored:development-0f3c2a1b"',
  ].join("\n");

  async function withEnvironment(installation: Installation): Promise<void> {
    await staged(installation);
    const env = path.join(installation.work, "new/etc/restored/env");
    await mkdir(env, { recursive: true });
    await writeFile(
      path.join(env, "ekklesia.env"),
      [
        "S3_ENDPOINT=https://object-storage:8333",
        "S3_REGION=us-east-1",
        "S3_FORCE_PATH_STYLE=true",
        "S3_BUCKET_PREFIX=ekklesia",
        "S3_ACCESS_KEY=Storage-Access-77",
        `S3_SECRET_KEY=${STORAGE_SECRET}`,
        "",
      ].join("\n"),
    );
  }

  it("imports the objects as the installation's own identity, from a file the image's user alone reads", async () => {
    const installation = await Installation.create();
    await withEnvironment(installation);
    const result = await installation.run(
      [TARGET, IMPORT, "act_restore_objects && echo IMPORTED"].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("    Imported 3 objects in 1 bucket.");
    const [call] = await installation.lines("docker-calls");
    expect(call).toMatch(
      /^run --rm --network ekklesia-restored_storage --read-only --cap-drop ALL --security-opt no-new-privileges --init /u,
    );
    for (const part of [
      "--env NODE_EXTRA_CA_CERTS=/run/ekklesia/tls/ca.crt",
      "--env EKKLESIA_STORAGE_IMPORT_CREDENTIALS_FILE=/run/ekklesia/restore/credentials",
      "--env S3_ENDPOINT=https://object-storage:8333 --env S3_REGION=us-east-1 --env S3_FORCE_PATH_STYLE=true --env S3_BUCKET_PREFIX=ekklesia",
      "/state-root/.restore/restored.files/backup/objects:/import:ro",
      "--entrypoint node ekklesia-restored:development-0f3c2a1b core/dist/cli/storage-import.js --from /import",
    ]) {
      expect(call).toContain(part);
    }
    // The secret only in the file, never an argument or the output; the file gone afterwards.
    expect(call).not.toContain(STORAGE_SECRET);
    expect(call).not.toContain("Storage-Access-77");
    expect(result.output).not.toContain(STORAGE_SECRET);
    expect(await installation.read("credentials-seen")).toBe(
      `Storage-Access-77\n${STORAGE_SECRET}\n`,
    );
    expect(await installation.read("credentials-mode")).toBe("400\n");
    expect(await installation.exists("state-root/.restore/restored.storage-credentials")).toBe(
      false,
    );
    expect(await installation.read("chowned")).toContain(
      `-R 1000:1000 -- ${installation.work}/${STAGED}/objects`,
    );
    expect(await installation.read("new/state/restored/steps/restore-objects.imported")).toBe(
      `${FILES}\n`,
    );
  });

  it("reads object storage itself again whenever the step is verified, as the installation's own identity", async () => {
    const installation = await Installation.create();
    await withEnvironment(installation);
    const marker = path.join(
      installation.work,
      "new/state/restored/steps/restore-objects.imported",
    );
    // No record of the step: nothing is read.
    let result = await installation.run(
      [TARGET, IMPORT, "verify_restore_objects || echo UNVERIFIED"].join("\n"),
    );
    expect(result.output).toContain("UNVERIFIED");
    expect(await installation.read("docker-calls")).toBeUndefined();
    await mkdir(path.dirname(marker), { recursive: true });
    await writeFile(marker, `${FILES}\n`);
    for (const [settings, expected] of [
      ["", "VERIFIED"],
      ["export CHECK_FAILS=1", "UNVERIFIED"],
    ] as const) {
      result = await installation.run(
        [
          TARGET,
          IMPORT,
          settings,
          "if verify_restore_objects; then echo VERIFIED; else echo UNVERIFIED; fi",
        ].join("\n"),
      );
      expect(result.output.trim().split("\n").at(-1), settings).toBe(expected);
      const call = (await installation.lines("docker-calls")).at(-1) as string;
      expect(call).toContain(
        "--entrypoint node ekklesia-restored:development-0f3c2a1b core/dist/cli/storage-import.js --from /import --check",
      );
      expect(call).toContain("/state-root/.restore/restored.files/backup/objects:/import:ro");
      expect(call).not.toContain(STORAGE_SECRET);
      expect(await installation.read("credentials-mode")).toBe("400\n");
      expect(await installation.exists("state-root/.restore/restored.storage-credentials")).toBe(
        false,
      );
    }
  });

  it("imports again, when a continued restore finds an object missing, before it counts the step done", async () => {
    const installation = await Installation.create();
    await withEnvironment(installation);
    const result = await installation.run(
      [
        TARGET,
        IMPORT,
        "write_record() { :; }",
        "export CHECK_FAILS_ONCE=1",
        'mkdir -p "$state_directory/steps"',
        'mark_step restore-objects "$(inputs_restore_objects)"',
        'printf "%s\\n" "${restore_chosen[files]}" >"$(restore_objects_marker)"',
        'step_number=0; step_total=14; run_step restore-objects "the run\'s objects" && echo DONE',
      ].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("==> [1/14] restore-objects: the run's objects");
    expect(result.output).not.toContain("done, and verified again");
    expect(result.output).toContain("    Imported 3 objects in 1 bucket.");
    expect(result.output).toContain("DONE");
    const calls = await installation.lines("docker-calls");
    expect(calls.map((call) => (call.endsWith(" --check") ? "check" : "import"))).toEqual([
      "check",
      "import",
      "check",
    ]);
  });

  it("leaves no copy of the identity when its file is interrupted, or fails, before it is renamed into place", async () => {
    const installation = await Installation.create();
    await withEnvironment(installation);
    const credentials = "state-root/.restore/restored.storage-credentials";
    // Killed between write_file's staged copy and its rename: the copy is what is left.
    let result = await installation.run(
      [
        TARGET,
        IMPORT,
        "current_step=restore-objects",
        "export EKKLESIA_INSTALL_FAULT=restore-objects:mid",
        "act_restore_objects",
      ].join("\n"),
    );
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("fault injected at restore-objects:mid");
    expect(await installation.exists(`${credentials}.next`)).toBe(true);
    expect(await installation.exists(credentials)).toBe(false);
    expect(await installation.read("docker-calls")).toBeUndefined();
    // The restore's cleanup, at its end however it ends, removes the copy.
    result = await installation.run([TARGET, "restore_cleanup && echo CLEANED"].join("\n"));
    expect(result.output).toContain("CLEANED");
    expect(await installation.exists(`${credentials}.next`)).toBe(false);
    // The next import removes whatever is under either name before it writes the identity: never
    // writing through what an earlier run left there.
    await writeFile(path.join(installation.work, "elsewhere"), "untouched\n");
    await symlink(
      path.join(installation.work, "elsewhere"),
      path.join(installation.work, `${credentials}.next`),
    );
    result = await installation.run(
      [TARGET, IMPORT, "act_restore_objects && echo IMPORTED"].join("\n"),
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("IMPORTED");
    expect(await installation.read("elsewhere")).toBe("untouched\n");
    expect(await installation.read("credentials-seen")).toBe(
      `Storage-Access-77\n${STORAGE_SECRET}\n`,
    );
    expect(await installation.exists(credentials)).toBe(false);
    expect(await installation.exists(`${credentials}.next`)).toBe(false);
    // A rename that fails: nothing runs, and neither name is left.
    await rm(path.join(installation.work, "docker-calls"));
    result = await installation.run(
      [TARGET, IMPORT, "mv() { return 1; }", "act_restore_objects"].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `run ${RUN}'s objects could not be imported into the new object storage`,
    );
    expect(await installation.read("docker-calls")).toBeUndefined();
    expect(await installation.exists(credentials)).toBe(false);
    expect(await installation.exists(`${credentials}.next`)).toBe(false);
  });

  it("removes the identity's file and records nothing when the import fails", async () => {
    const installation = await Installation.create();
    await withEnvironment(installation);
    const result = await installation.run(
      [TARGET, IMPORT, "export IMPORT_FAILS=1", "act_restore_objects"].join("\n"),
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `run ${RUN}'s objects could not be imported into the new object storage`,
    );
    expect(await installation.exists("state-root/.restore/restored.storage-credentials")).toBe(
      false,
    );
    expect(await installation.exists("new/state/restored/steps/restore-objects.imported")).toBe(
      false,
    );
  });
});

describe("restore: the migration plan (§15 step 6)", () => {
  it("must be empty: nothing is migrated", async () => {
    for (const [plan, code, expected] of [
      [
        "Migration plan (24 applied, 0 pending, 0 approval-blocked)",
        0,
        "The migration plan against the restored database is empty",
      ],
      [
        "Migration plan (23 applied, 1 pending, 0 approval-blocked)",
        1,
        `the migration plan against run ${RUN} is not empty (1 pending, 0 needing approval)`,
      ],
    ] as const) {
      const installation = await Installation.create();
      const result = await installation.run(
        [TARGET, `migration_plan() { echo "${plan}"; }`, "act_restore_migrations"].join("\n"),
      );
      expect(result.code, plan).toBe(code);
      expect(result.output).toContain(expected);
    }
  });
});

describe("restore: an instance a restore made", () => {
  async function recorded(
    result: string | null,
    options: { directoriesDone?: boolean } = {},
  ): Promise<Installation> {
    const installation = await Installation.create();
    await mkdir(path.join(installation.work, "new/state/restored/steps"), { recursive: true });
    if (result !== null) {
      await writeFile(
        path.join(installation.work, "new/state/restored/restore"),
        `mode=proof\nrun=${RUN}\ninstallation=${INSTALLATION}\nresult=${result}\nat=2026-12-08T03:00:00Z\n`,
      );
    }
    if (options.directoriesDone === true) {
      await writeFile(
        path.join(installation.work, "new/state/restored/steps/directories"),
        "inputs=sha256:1\n",
      );
    }
    return installation;
  }

  const CHECK = (settings: string): string =>
    [
      TARGET,
      `installation_id() { printf '%s' ${INSTALLATION}; }; list_project_resources() { :; }`,
      'restore_run=""',
      settings,
      'restore_target_check && echo "RESUMING ${restore_run} ${restore_resuming}"',
    ].join("\n");

  it("is continued only in its mode, from its run, and never once it is restored", async () => {
    let installation = await recorded("in-progress");
    let result = await installation.run(CHECK(""));
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(`RESUMING ${RUN} 1`);
    for (const [settings, expected] of [
      [
        `restore_run=20261208T023005Z-4d4d4d4d`,
        `instance restored is being restored from run ${RUN}; a restore continues from the run it began with`,
      ],
      [
        "restore_mode=takeover",
        "instance restored is being restored in proof mode; a restore continues in the mode it began in",
      ],
    ] as const) {
      result = await installation.run(CHECK(settings));
      expect(result.code, settings).toBe(1);
      expect(result.output).toContain(expected);
    }
    installation = await recorded("restored");
    result = await installation.run(CHECK(""));
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `instance restored was already restored from run ${RUN}; it is never restored again.`,
    );
  });

  it("refuses an installation no restore made, and says how to clear one an interruption left", async () => {
    let installation = await recorded(null, { directoriesDone: true });
    let result = await installation.run(CHECK(""));
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `instance restored is installed on this host (installation ${INSTALLATION}).`,
    );
    installation = await recorded(null);
    result = await installation.run(CHECK(""));
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      "was left by an install or restore run interrupted before its first step was done: discard it (ekklesia-install discard --instance restored)",
    );
  });

  it("is refused by install and configure until it leaves isolation", async () => {
    for (const [result, expected] of [
      [
        "in-progress",
        "and that restore was interrupted: run ekklesia-install restore --mode proof again to continue it.",
      ],
      ["restored", `instance restored was restored from run ${RUN} and has not left isolation`],
    ] as const) {
      const installation = await recorded(result);
      const refused = await installation.run(
        [TARGET, `install_id=${INSTALLATION}`, "refuse_restored_instance"].join("\n"),
      );
      expect(refused.code, result).toBe(1);
      expect(refused.output).toContain(expected);
      expect(refused.output).toContain(
        "This command would start it outside isolation; nothing was changed.",
      );
    }
    const installation = await recorded(null);
    const allowed = await installation.run(
      [TARGET, `install_id=${INSTALLATION}`, "refuse_restored_instance && echo ALLOWED"].join("\n"),
    );
    expect(allowed.output).toContain("ALLOWED");
  });

  it("is refused by the install and configure commands themselves, before anything else", async () => {
    const code = await readFile(path.join(repositoryRoot, "deploy", "ekklesia-install"), "utf8");
    for (const command of ["command_install", "command_configure"]) {
      const body = code.slice(code.indexOf(`${command}() {`));
      const guard = body.indexOf("refuse_restored_instance");
      expect(guard, command).toBeGreaterThan(
        body.indexOf('set_installation_id "$(installation_id)"'),
      );
      expect(guard, command).toBeLessThan(body.indexOf("add_backup_overlay"));
    }
  });
});

describe("restore: the site CA (CERTIFICATES=private-ca, ADR 0112 §3a, §7, §8)", () => {
  /** A real site CA in the run's routing/site-ca, as server-certificate.sh new-authority makes one. */
  async function siteCa(installation: Installation): Promise<string> {
    const directory = path.join(
      installation.work,
      STAGED,
      "configuration",
      "etc",
      "routing",
      "site-ca",
    );
    await mkdir(path.dirname(directory), { recursive: true });
    await execFileAsync("sh", [
      path.join(repositoryRoot, "deploy", "scripts", "server-certificate.sh"),
      "new-authority",
      directory,
      "Site CA for ekklesia.example.org",
      "ekklesia.example.org",
      "storage.example.org",
    ]);
    return directory;
  }
  // The key and its directory, root's alone as the restore leaves them: CI runs the tests as an ordinary
  // user, whose files read as root's here.
  const OWNED = `eval "restore_stat() $(declare -f stat | sed 1d)"
stat() { if [[ "$2" == "%u %a" ]]; then command stat -c "0 %a" "\${@:3}"; else restore_stat "$@"; fi; }
mkdir -p "$scripts_directory" && cp "$checkout/deploy/scripts/server-certificate.sh" "$scripts_directory/"`;
  const answers = {
    ...HOST_ANSWERS,
    OWNER_EMAIL: "owner@example.org",
    PASSWORD_BREACH_CHECK: "off",
  };

  it("puts the run's site CA back whole, root's alone, so the install run taking it over finds no missing material", async () => {
    const installation = await Installation.create();
    await staged(installation);
    const run = await siteCa(installation);
    const result = await installation.run(
      [
        TARGET,
        TRUST,
        OWNED,
        "act_restore_configuration && verify_restore_configuration && echo CONFIGURATION-VERIFIED",
        'stat -c "%a" "$(site_ca_directory)"',
        // The install run that takes it over, with private-ca: its tls step finds the site CA whole (this
        // run's other material is stood in for, so only the site CA's line is read).
        'answers[PROXY]=caddy; answers[CERTIFICATES]=private-ca; damaged_material | grep "site CA" || echo no-site-damage',
      ].join("\n"),
      { answers },
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("CONFIGURATION-VERIFIED\n700\nno-site-damage\n");
    for (const file of ["ca.crt", "ca.key"]) {
      expect(await installation.read(`new/etc/restored/routing/site-ca/${file}`)).toBe(
        await readFile(path.join(run, file), "utf8"),
      );
    }
    // Never the site certificate: the takeover issues it again from the site CA.
    expect(await installation.exists("new/etc/restored/routing/site")).toBe(false);
    expect(await installation.exists("new/etc/restored/routing/.site-ca.restoring")).toBe(false);
  });

  it("stops, keeping no part of it, when the run's site CA is not whole, and never makes one again", async () => {
    const installation = await Installation.create();
    await staged(installation);
    const run = await siteCa(installation);
    await execFileAsync("openssl", [
      "genpkey",
      "-algorithm",
      "ed25519",
      "-out",
      path.join(run, "ca.key"),
    ]);
    const result = await installation.run(
      [TARGET, TRUST, OWNED, "act_restore_configuration"].join("\n"),
      { answers },
    );
    expect(result.code).toBe(1);
    expect(result.output).toContain(
      `run ${RUN}'s site CA is not whole (its key is missing or is not its certificate's, or is not root's alone). Every device trusts it, so a new one is never made silently`,
    );
    expect(await installation.exists("new/etc/restored/routing/site-ca")).toBe(false);
    expect(await installation.exists("new/etc/restored/env")).toBe(false);
  });

  it("verifies the run's site CA in place byte for byte, and leaves none where the run had none", async () => {
    const installation = await Installation.create();
    await staged(installation);
    await siteCa(installation);
    const result = await installation.run(
      [
        TARGET,
        TRUST,
        OWNED,
        "act_restore_configuration && verify_restore_configuration || exit 1",
        `run="$WORK/${STAGED}/configuration/etc/routing/site-ca"`,
        'judge() { cp -a "$run" "$WORK/run.saved"; cp -a "$(site_ca_directory)" "$WORK/site.saved"',
        '  if (eval "$1"; verify_restore_configuration) >/dev/null 2>&1; then echo "verified: $1"; else echo "not verified: $1"; fi',
        '  rm -rf "$run" "$(site_ca_directory)"; mv "$WORK/run.saved" "$run"; mv "$WORK/site.saved" "$(site_ca_directory)"; }',
        "judge :",
        'judge "rm -r -- \\$(site_ca_directory)"',
        'judge "rm -- \\$(site_ca_directory)/ca.key"',
        'judge "chmod 644 \\$(site_ca_directory)/ca.key"',
        'judge "openssl genpkey -algorithm ed25519 -out \\$(site_ca_directory)/ca.key"',
        'judge "openssl genpkey -algorithm ed25519 -out \\$run/ca.key"',
        // The run had none: none is verified in place, whatever is here.
        'judge "rm -r -- \\$run"',
      ].join("\n"),
      { answers },
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output.trim().split("\n")).toEqual([
      "verified: :",
      "not verified: rm -r -- $(site_ca_directory)",
      "not verified: rm -- $(site_ca_directory)/ca.key",
      "not verified: chmod 644 $(site_ca_directory)/ca.key",
      "not verified: openssl genpkey -algorithm ed25519 -out $(site_ca_directory)/ca.key",
      "not verified: openssl genpkey -algorithm ed25519 -out $run/ca.key",
      "verified: rm -r -- $run",
    ]);
    const none = await Installation.create();
    await staged(none);
    const without = await none.run(
      [
        TARGET,
        TRUST,
        OWNED,
        "act_restore_configuration && verify_restore_configuration && echo VERIFIED",
      ].join("\n"),
      { answers },
    );
    expect(without.code, without.output).toBe(0);
    expect(without.output).toContain("VERIFIED");
    expect(await none.exists("new/etc/restored/routing/site-ca")).toBe(false);
  });

  it("in a compromise recovery, makes a new site CA for the installation's names, never the run's, and keeps it once the credentials are committed", async () => {
    const installation = await Installation.create();
    await staged(installation, { realCa: true });
    const run = await siteCa(installation);
    const result = await installation.run(
      [
        TARGET,
        TRUST,
        COMPROMISE,
        OWNED,
        "act_restore_configuration && verify_restore_configuration && echo CONFIGURATION-VERIFIED",
        "restore_compromise_held_elsewhere",
      ].join("\n"),
      { answers },
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain("CONFIGURATION-VERIFIED");
    const made = (await installation.read("new/etc/restored/routing/site-ca/ca.crt")) ?? "";
    const runCa = await readFile(path.join(run, "ca.crt"), "utf8");
    expect(caIdentity(made)).not.toBe(caIdentity(runCa));
    // Constrained, critically, to exactly this installation's names, as a first install makes it.
    const text = (
      await execFileAsync("openssl", [
        "x509",
        "-noout",
        "-text",
        "-in",
        path.join(installation.work, "new/etc/restored/routing/site-ca/ca.crt"),
      ])
    ).stdout;
    expect(text).toContain("X509v3 Name Constraints: critical");
    expect(text).toContain("DNS:proof.example.org");
    expect(text).toContain("DNS:storage.proof.example.org");
    expect(text).not.toContain("DNS:ekklesia.example.org");
    // Listed with what is held elsewhere: every device trusts the new one, by its fingerprint.
    const fingerprint = new X509Certificate(made).fingerprint256;
    expect(result.output).toContain(
      `The site CA on every device that trusted the old host's: remove it, and trust the new one after checking its SHA-256 fingerprint ${fingerprint}`,
    );
    // Resumed once the credentials are committed: the new one is kept, never made again.
    const again = await installation.run(
      [
        TARGET,
        TRUST,
        COMPROMISE,
        OWNED,
        "act_restore_configuration && verify_restore_configuration && echo VERIFIED",
      ].join("\n"),
      { answers },
    );
    expect(again.code, again.output).toBe(0);
    expect(await installation.read("new/etc/restored/routing/site-ca/ca.crt")).toBe(made);
    // The run's own put in its place is never taken for a new one.
    const restored = await installation.run(
      [
        TARGET,
        TRUST,
        COMPROMISE,
        OWNED,
        `cp "$WORK/${STAGED}/configuration/etc/routing/site-ca/ca.crt" "$WORK/${STAGED}/configuration/etc/routing/site-ca/ca.key" "$(site_ca_directory)/"`,
        "act_restore_configuration",
      ].join("\n"),
      { answers },
    );
    expect(restored.code).toBe(1);
    expect(restored.output).toContain(
      "new site CA is not whole, is run " +
        RUN +
        "'s own, or could not be told apart from the run's",
    );
  });
  it("stops at a run whose network answers say private-ca but whose files hold no site CA, never taking it for a run that had none", async () => {
    const network = (certificates: string) =>
      `printf 'proxy=caddy\\ncertificates=${certificates}\\n' >"$WORK/${STAGED}/configuration/etc/network"`;
    // Incomplete: the run said private-ca, and its whole routing/site-ca/ is missing from its files.
    const incomplete = await Installation.create();
    await staged(incomplete);
    const lacking = await incomplete.run(
      [
        TARGET,
        TRUST,
        OWNED,
        network("private-ca"),
        `restore_mode=takeover; install_id=${INSTALLATION}`,
        // A run of the restore as it stages the run's files: it stops before anything is recorded.
        '(restore_stage_files() { :; }; restore_prepare() { echo "kind: ${restore_site_ca}"; exit 0; }; restore_now) || echo STOPPED-AT-STAGING',
        // The configuration step, and its verification, refuse it too.
        "(act_restore_configuration) || echo STOPPED-AT-CONFIGURATION",
        "verify_restore_configuration || echo NOT-VERIFIED",
      ].join("\n"),
      { answers },
    );
    expect(lacking.code, lacking.output).toBe(0);
    expect(lacking.output).not.toContain("kind:");
    expect(lacking.output).toContain("STOPPED-AT-STAGING\n");
    expect(lacking.output).toContain("STOPPED-AT-CONFIGURATION\n");
    expect(lacking.output).toContain("NOT-VERIFIED\n");
    expect(lacking.output).toContain(
      `run ${RUN}'s network answers say CERTIFICATES=private-ca, but its files hold no site CA (routing/site-ca/), which every member's device trusts: they are incomplete, and are never taken for a run that had none`,
    );
    expect(await incomplete.exists("new/etc/restored/routing/site-ca")).toBe(false);
    expect(await incomplete.exists("new/etc/restored/env")).toBe(false);
    expect(await incomplete.exists("new/state/restored/restore")).toBe(false);
    // A run with no site CA whose network answers say another way to its certificates is one that had
    // none, as before: restored, verified, and recorded so.
    const other = await Installation.create();
    await staged(other);
    const none = await other.run(
      [
        TARGET,
        TRUST,
        OWNED,
        network("dns-01"),
        `restore_mode=takeover; install_id=${INSTALLATION}`,
        '(restore_stage_files() { :; }; restore_prepare() { echo "kind: ${restore_site_ca}"; exit 0; }; restore_now)',
        "act_restore_configuration && verify_restore_configuration && echo VERIFIED",
      ].join("\n"),
      { answers },
    );
    expect(none.code, none.output).toBe(0);
    expect(none.output).toContain("kind: none\n");
    expect(none.output).toContain("VERIFIED");
    expect(await other.exists("new/etc/restored/routing/site-ca")).toBe(false);
  });

  it("says in a takeover's record what it made of the site CA, read from the run's files by every run of it, and keeps that through every later result", async () => {
    const installation = await Installation.create();
    await staged(installation);
    await siteCa(installation);
    const result = await installation.run(
      [
        TARGET,
        `restore_mode=takeover; install_id=${INSTALLATION}`,
        // A run of the restore, a continued one too, as it stages the run's files.
        'kind() { local label="$1"; (restore_stage_files() { :; }; restore_prepare() { echo "${label}: ${restore_site_ca}"; exit 0; }; restore_now); }',
        "kind run",
        "restore_compromised_from=2026-12-07T00:00:00Z kind compromise",
        `rm -r -- "$WORK/${STAGED}/configuration/etc/routing/site-ca"`,
        "kind none",
        // Kept by every later record, unless set again, as the install run taking it over sets it.
        "restore_site_ca=restored; write_restore_record in-progress; restore_site_ca=",
        'write_restore_record verified "key=x"; echo "verified: $(recorded_restore site-ca)"',
        'write_restore_record taking-over "key=x"; echo "taking-over: $(recorded_restore site-ca)"',
        'echo "lines: $(grep -c "^site-ca=" "$(restore_record_file)")"',
      ].join("\n"),
      { answers },
    );
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      "run: restored\ncompromise: new\nnone: none\nverified: restored\ntaking-over: restored\nlines: 1\n",
    );
  });
});
