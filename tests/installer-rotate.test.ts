import { chmod, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  Installation,
  REPOSITORIES,
  removeScratch,
  repositoryRoot,
  SERVICE,
} from "./backup-test-support.js";

/**
 * `ekklesia-install rotate` (ADR 0102 §15; slice S12-4): every credential the installer generated and
 * keeps on this host, replaced together, on the live installation. The backup service is the fake one
 * of tests/fixtures/backup-service (its restic checks each REST password against the server's password
 * file, as rest-server does); the installation's own Compose, provisioning and Doctor stand in for
 * themselves and log that they ran, so the order is what is tested. The real roles, object storage and
 * backup service refusing the old credentials are proved by scripts/test-installer.sh and
 * scripts/test-backup-share-host.sh.
 */

afterAll(removeScratch);

const SOURCE = path.join(repositoryRoot, "deploy", "ekklesia-install");

/** The credentials gen-secrets.sh generates, by file and key (GENERATED_CREDENTIALS). */
const GENERATED: Array<[string, string]> = [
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
const ENV_FILES = [
  "ekklesia",
  "audit",
  "backup",
  "migrations",
  "module-database",
  "postgres",
  "object-storage",
];

/** Env files as an install leaves them, with what rotate must keep beside the generated values. */
const ENV_SET = [
  'scripts_directory="$checkout/deploy/scripts"',
  'mkdir -p "$WORK/etc/env"',
  'secrets="$(sh "$scripts_directory/gen-secrets.sh")"',
  'for file in "${ENV_FILES[@]}"; do printf "# %s.env, as the install wrote it\\n" "$file" >"$WORK/etc/env/$file.env"; done',
  'while read -r file key name; do printf "%s=%s\\n" "$key" "$(generated_secret "$secrets" "$name")" >>"$WORK/etc/env/$file.env"; done < <(printf "%s\\n" "${GENERATED_CREDENTIALS[@]}")',
  'printf "EKKLESIA_SMTP_PASSWORD=mail-relay-kept\\nEKKLESIA_MODULE_SECRET__EXAMPLE=module-kept\\nS3_ENDPOINT=http://object-storage:8333\\n" >>"$WORK/etc/env/ekklesia.env"',
  'printf "POSTGRES_USER=postgres\\nPOSTGRES_DB=ekklesia\\n" >>"$WORK/etc/env/postgres.env"',
  // The installation CA and its server certificates, as init-tls.sh makes them (not as root: 77), and
  // the database CA in each service's settings.
  'sh "$scripts_directory/init-tls.sh" "$(tls_directory)" >/dev/null 2>&1 || [ $? -eq 77 ]',
  'for file in ekklesia audit migrations; do printf "EKKLESIA_DATABASE_CA=%s\\n" "$(database_ca_value)" >>"$WORK/etc/env/$file.env"; done',
  'chmod 600 "$WORK"/etc/env/*.env',
].join("\n");

/** The backup job's files, as its step writes them: the storage identity, its file, the overlay. */
const BACKUP_JOB =
  'ensure_backup_storage_identity && ensure_backup_identities && write_if_changed "$(backup_overlay_file)" 600 root:root "$(backup_overlay_content)"';

/** The generated credentials in the env files, as one digest: everything but the database CA. */
const CREDENTIAL_DIGEST =
  'credential_digest() { (cd -- "$etc_directory/env" && for file in "${ENV_FILES[@]}"; do grep -v "^EKKLESIA_DATABASE_CA=" "$file.env"; done) | digest_of; }';

/** What rotate calls, each logging that it ran; the backup service is the fake one. */
const STUBS = [
  'scripts_directory="$checkout/deploy/scripts"; systemd_directory="$WORK/systemd"',
  CREDENTIAL_DIGEST,
  'calls() { printf "%s\\n" "$*" >>"$WORK/calls"; }',
  "add_ingress_overlay() { :; }; add_backup_overlay() { :; }; refuse_foreign_resources() { :; }",
  "take_anchors_lock() { calls anchors-lock; }; release_anchors_lock() { calls anchors-unlock; }",
  'healthy() { [[ ! -e "$WORK/unhealthy" ]]; }',
  'compose() { calls "compose $*"; }',
  'compose_up() { calls "up $*"; }',
  // Provisioned from the env files in place when it runs: the digest shows which set that was.
  'act_provision() { calls "provision $(credential_digest)"; }',
  "act_doctor() { calls doctor; }",
  // The certificates' services: each serves the pair on its disk, and is verified as its clients
  // verify it, by chain and name against the trust given (as in tests/installer-certificates.test.ts).
  'install() { local a=(); while (($#)); do case "$1" in -o | -g) shift 2 ;; *) a+=("$1"); shift ;; esac; done; command install "${a[@]}"; }',
  'service_container() { printf "container-%s\\n" "$1"; }',
  'restart_service() { calls "restart $1"; }',
  "write_certificates_report() { :; }",
  'verify_served() { local trust="${2:-$(tls_directory)/ca.crt}"; leaf_spec "$1"; calls "verify $1 against $(basename -- "$(dirname -- "$trust")")/$(basename -- "$trust")"; openssl verify -CAfile "$trust" -verify_hostname "${leaf_names[0]}" "$leaf_directory/$1.crt" >/dev/null 2>&1; }',
  // The backup service's own Compose, but for `stop`, which the fake Docker does not answer.
  'eval "fake_backup_compose() $(declare -f backup_compose | sed 1d)"',
  'backup_compose() { if [[ "$1" == stop ]]; then calls "backup-service stop"; rm -f "$WORK/fake/running-label"; else fake_backup_compose "$@"; fi; }',
].join("\n");
const ROTATE = `${STUBS}\nconfirm_name=main\ncommand_rotate`;
const RESUME = `${STUBS}\ncommand_rotate`;
/** rotate is given no install answers: an answers file holds only the share's new credentials. */
const NONE = { answers: {} };

async function rotatable(backups = true): Promise<Installation> {
  const installation = await Installation.create();
  const etc = path.join(installation.work, "etc");
  await mkdir(path.join(etc, "compose"), { recursive: true });
  await copyFile(
    path.join(repositoryRoot, "deploy", "compose.yaml"),
    path.join(etc, "compose", "compose.yaml"),
  );
  await mkdir(path.join(installation.work, "state", "steps"), { recursive: true });
  await mkdir(path.join(installation.work, "state", "logs"), { recursive: true });
  await writeFile(path.join(installation.work, "state", "steps", "doctor"), "inputs=sha256:x\n");
  const made = await installation.run(ENV_SET);
  expect(made.code, made.output).toBe(0);
  if (backups) {
    await installation.recordDestination();
    const service = await installation.run(`${SERVICE}\n${REPOSITORIES}\n${BACKUP_JOB}`);
    expect(service.code, service.output).toBe(0);
  }
  return installation;
}

/** An env file as staged or in service, but for the database CA, which follows tls/ca.crt as it is
 * (rotate_env_content). */
function credentials(content: string | undefined): string {
  return (content ?? "")
    .split("\n")
    .filter((line) => !line.startsWith("EKKLESIA_DATABASE_CA="))
    .join("\n");
}

/** env_get, for the tests. */
function value(content: string | undefined, key: string): string {
  const line = (content ?? "").split("\n").find((entry) => entry.startsWith(`${key}=`));
  return line === undefined ? "" : line.slice(key.length + 1);
}

/** A database URL with its password taken out. */
function shape(url: string): string {
  return url.replace(/^(postgresql:\/\/[^:/@]+:)[^@]*(@.*)$/u, "$1<password>$2");
}

async function envFiles(installation: Installation): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const file of ENV_FILES)
    files[file] = (await installation.read(`etc/env/${file}.env`)) ?? "";
  return files;
}

/** Every secret value in the env files and the backup's credential files. */
async function secretValues(installation: Installation): Promise<string[]> {
  const found: string[] = [];
  const env = await envFiles(installation);
  for (const [file, key] of GENERATED) {
    const current = value(env[file], key);
    found.push(key.endsWith("_URL") ? (current.match(/:([0-9a-f]+)@/u)?.[1] ?? "") : current);
  }
  for (const line of await installation.lines("etc/backup/credentials/storage/credentials")) {
    found.push(line);
  }
  for (const repository of ["data", "anchors"]) {
    const url = (await installation.read(`etc/backup/credentials/${repository}/repository`)) ?? "";
    found.push(url.match(/:([0-9a-f]{64})@/u)?.[1] ?? "");
  }
  return found.filter((secret) => secret.length >= 20);
}

/** What a run showed or passed on: the output, and every argument Docker, restic or a stand-in got. */
async function shown(installation: Installation, output: string): Promise<string> {
  const logs = await Promise.all(
    ["docker-calls", "restic-calls", "calls"].map(
      async (file) => (await installation.read(file)) ?? "",
    ),
  );
  return [output, ...logs].join("\n");
}

describe("rotate: every generated credential, replaced together", () => {
  it("replaces the identity secret, the roles' passwords, the storage keys and the backup's passwords, and keeps everything else", async () => {
    const installation = await rotatable();
    const before = await envFiles(installation);
    const oldSecrets = await secretValues(installation);
    const oldStorage = await installation.lines("etc/backup/credentials/storage/credentials");
    const oldOverlay = await installation.read("etc/backup-storage.yaml");
    const oldEntries = await installation.lines("etc/backup/service/htpasswd");
    await installation.run(
      'mkdir -p "$WORK/old-trust" && cp "$(tls_directory)/ca.crt" "$WORK/old-trust/installation.crt" && cp "$(tls_directory)/ca.key" "$WORK/old-trust/installation.key" && cp "$(backup_directory)/ca/ca.crt" "$WORK/old-trust/backup.crt"',
    );
    const oldKeys = await Promise.all(
      ["data", "anchors"].map((repository) =>
        installation.read(`etc/backup/credentials/${repository}/key`),
      ),
    );
    await installation.run(
      'mkdir -p "$WORK/old" && cp -r "$WORK/etc/backup/credentials/data" "$WORK/old/data"',
    );
    const starts = (await installation.lines("starts")).length;

    const result = await installation.run(ROTATE, NONE);
    expect(result.code, result.output).toBe(0);
    expect(result.output).toContain(
      "Rotated: instance main's credentials and certificate authorities are new, its services run with them, and Doctor passed.",
    );

    const after = await envFiles(installation);
    for (const [file, key] of GENERATED) {
      const old = value(before[file], key);
      const now = value(after[file], key);
      expect(now, `${file} ${key}`).not.toBe("");
      expect(now, `${file} ${key}`).not.toBe(old);
      if (key.endsWith("_URL")) expect(shape(now), key).toBe(shape(old));
    }
    // The storage keys are one pair, in two files.
    expect(value(after.ekklesia, "S3_ACCESS_KEY")).toBe(
      value(after["object-storage"], "AWS_ACCESS_KEY_ID"),
    );
    expect(value(after.ekklesia, "S3_SECRET_KEY")).toBe(
      value(after["object-storage"], "AWS_SECRET_ACCESS_KEY"),
    );
    // Everything else in the env files is as it was: comments, settings, the mail relay's password and
    // module secrets (held elsewhere, and only listed), postgres.env whole.
    const generatedKeys = new Set([...GENERATED.map(([, key]) => key), "EKKLESIA_DATABASE_CA"]);
    const rest = (content: string) =>
      content.split("\n").filter((line) => !generatedKeys.has(line.split("=")[0] ?? ""));
    for (const file of ENV_FILES) {
      expect(rest(after[file] ?? ""), file).toEqual(rest(before[file] ?? ""));
      expect(await installation.mode(`etc/env/${file}.env`), file).toBe("600");
    }
    expect(after.postgres).toBe(before.postgres);

    // The backup storage identity is new, object storage's identities file names it and no other, and
    // the overlay's label changes with it, so Compose starts object storage again to read it.
    const storage = await installation.lines("etc/backup/credentials/storage/credentials");
    expect(storage).toHaveLength(2);
    expect(storage[0]).not.toBe(oldStorage[0]);
    expect(storage[1]).not.toBe(oldStorage[1]);
    expect(await installation.mode("etc/backup/credentials/storage/credentials")).toBe("400");
    const identities = (await installation.read("etc/backup/storage/identities.json")) ?? "";
    expect(identities).toContain(`"accessKey":"${storage[0]}","secretKey":"${storage[1]}"`);
    expect(identities).not.toContain(oldStorage[0]);
    expect(await installation.read("etc/backup-storage.yaml")).not.toBe(oldOverlay);
    const overlay = await installation.run(
      'cmp -s "$(backup_overlay_file)" <(backup_overlay_content) && echo OVERLAY-CURRENT',
    );
    expect(overlay.output).toContain("OVERLAY-CURRENT");

    // The REST passwords are new, the server's entries made again (the keys user's would be kept), the
    // server started again; the unattended keys are as they were.
    const entries = await installation.lines("etc/backup/service/htpasswd");
    expect(entries).toHaveLength(2);
    for (const entry of entries) expect(oldEntries).not.toContain(entry);
    expect((await installation.lines("starts")).length).toBe(starts + 1);
    expect(
      await Promise.all(
        ["data", "anchors"].map((repository) =>
          installation.read(`etc/backup/credentials/${repository}/key`),
        ),
      ),
    ).toEqual(oldKeys);
    // The old REST password is refused by the server; the new one opens the repository.
    const old = await installation.run(
      'RESTIC_REPOSITORY_FILE="$WORK/old/data/repository" RESTIC_PASSWORD_FILE="$WORK/old/data/key" "$WORK/bin/restic" cat config',
    );
    expect(old.code).toBe(1);
    expect(old.output).toContain("401 Unauthorized");
    const reaches = await installation.run(
      "restic_reaches data && restic_reaches anchors && echo REACHES",
    );
    expect(reaches.output).toContain("REACHES");

    // In order: the anchors' lock; api and audit stopped; the files; the roles provisioned from the new
    // set; postgres and object storage started again, then api and audit; the installation CA rotated
    // with ca-rotate's phases and no overlap (the bundle given to api and audit, every server
    // certificate reissued and verified against the new CA alone, then the new CA alone given to them);
    // Doctor.
    const final = await installation.run(`${CREDENTIAL_DIGEST}\ncredential_digest`);
    expect(await installation.lines("calls")).toEqual([
      "anchors-lock",
      "compose stop --timeout 60 api audit",
      "up rotate --no-deps postgres",
      `provision ${final.output.trim()}`,
      "up rotate --no-deps --force-recreate postgres object-storage",
      "up rotate --no-deps --force-recreate api audit",
      "up ca-rotate --no-deps --force-recreate api audit",
      "verify postgres against tls/ca.crt",
      "verify object-storage against tls/ca.crt",
      "restart postgres",
      "verify postgres against tls/ca.crt",
      "restart object-storage",
      "verify object-storage against tls/ca.crt",
      "verify postgres against rotation/ca.crt",
      "verify object-storage against rotation/ca.crt",
      "up ca-rotate --no-deps --force-recreate api audit",
      "verify postgres against tls/ca.crt",
      "verify object-storage against tls/ca.crt",
      "doctor",
      "anchors-unlock",
    ]);

    // The installation CA is a new one, alone in the trust and in every service's settings; each server
    // certificate is the new CA's and no longer verifies against the old; the old CA and its key are
    // archived, root-only; no rotation is left under way.
    const trust = await installation.run(`
      cmp -s "$(tls_directory)/ca.crt" "$WORK/old-trust/installation.crt" || echo NEW-CA
      cmp -s "$(tls_directory)/ca.key" "$WORK/old-trust/installation.key" || echo NEW-KEY
      echo "certificates=$(grep -c 'BEGIN CERTIFICATE' "$(tls_directory)/ca.crt")"
      for file in ekklesia audit migrations; do
        [[ "$(env_get "$etc_directory/env/$file.env" EKKLESIA_DATABASE_CA)" == "$(database_ca_value)" ]] && echo "$file=current"
      done
      for name in postgres object-storage; do
        openssl verify -CAfile "$(tls_directory)/ca.crt" -verify_hostname "$name" "$(tls_directory)/$name.crt" >/dev/null 2>&1 && echo "$name=new"
        openssl verify -CAfile "$WORK/old-trust/installation.crt" "$(tls_directory)/$name.crt" >/dev/null 2>&1 || echo "$name=refused-by-old"
      done
      cmp -s "$(ls -d "$(tls_directory)"/archive/*/)previous.crt" "$WORK/old-trust/installation.crt" && echo ARCHIVED
      stat -c '%a' "$(ls -d "$(tls_directory)"/archive/*/)"
      echo "phase=$(rotation_phase installation)"`);
    expect(trust.output.trim().split("\n")).toEqual([
      "NEW-CA",
      "NEW-KEY",
      "certificates=1",
      "ekklesia=current",
      "audit=current",
      "migrations=current",
      "postgres=new",
      "postgres=refused-by-old",
      "object-storage=new",
      "object-storage=refused-by-old",
      "ARCHIVED",
      "700",
      "phase=none",
    ]);
    // The backup service's CA is new, and its server's certificate is the new CA's alone.
    const backupTrust = await installation.run(`
      cmp -s "$(backup_directory)/ca/ca.crt" "$WORK/old-trust/backup.crt" || echo NEW-CA
      openssl verify -CAfile "$(backup_directory)/ca/ca.crt" "$(backup_directory)/service/tls/server.crt" >/dev/null 2>&1 && echo server=new
      openssl verify -CAfile "$WORK/old-trust/backup.crt" "$(backup_directory)/service/tls/server.crt" >/dev/null 2>&1 || echo server=refused-by-old
      backup_ca_valid && backup_tls_valid && echo VALID`);
    expect(backupTrust.output.trim().split("\n")).toEqual([
      "NEW-CA",
      "server=new",
      "server=refused-by-old",
      "VALID",
    ]);

    // Recorded in the history; the journal and the staging are gone.
    expect((await installation.lines("state/history")).at(-1)).toMatch(
      /^rotate \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/u,
    );
    expect(await installation.exists("state/rotate")).toBe(false);
    expect(await installation.exists("etc/rotate")).toBe(false);
    // What it did not change, and where each is changed.
    for (const held of [
      "The backup share account's password",
      "The recovery keys R, R′ and K",
      "The mail relay's password",
      "Module secrets",
      "A DNS provider token",
    ]) {
      expect(result.output).toContain(held);
    }

    // No secret, old or new, was shown or made an argument.
    const seen = await shown(installation, result.output);
    for (const secret of [...oldSecrets, ...(await secretValues(installation))]) {
      expect(seen).not.toContain(secret);
    }
  });

  it("without backups, replaces the installation's own credentials and touches nothing of a backup", async () => {
    const installation = await rotatable(false);
    const before = await envFiles(installation);
    const result = await installation.run(ROTATE, NONE);
    expect(result.code, result.output).toBe(0);
    const after = await envFiles(installation);
    expect(value(after.ekklesia, "EKKLESIA_IDENTITY_SECRET")).not.toBe(
      value(before.ekklesia, "EKKLESIA_IDENTITY_SECRET"),
    );
    const calls = await installation.lines("calls");
    expect(calls).not.toContain("anchors-lock");
    expect(calls.at(-1)).toBe("doctor");
    expect(await installation.exists("etc/backup")).toBe(false);
    expect(result.output).not.toContain("backup share");
  });

  it("names each verifier outside the installation that must take the new CA, and the proxies to pair again", async () => {
    const installation = await rotatable(false);
    const listed = await installation.run(
      'recorded_network() { case "$1" in proxy) echo other ;; proxy-listen) echo 192.0.2.10:9443 ;; esac; }\nrotate_new_trust',
    );
    expect(listed.output).toContain("The installation CA is new: until each of these trusts");
    expect(listed.output).toContain(
      "your proxy on this host, which verifies the routing endpoint against",
    );
    expect(listed.output).toContain(
      "each proxy on another machine, which verifies 192.0.2.10:9443 against the copy of",
    );
    expect(listed.output).toContain(
      "paired again: for each, ekklesia-install proxy-client issue --name <name> --csr <request made on that machine>.",
    );
    // With nothing outside the installation that verifies it, nothing is listed.
    expect((await installation.run("rotate_new_trust")).output).toBe("");
  });

  it("asks for the instance's name, and changes nothing without it", async () => {
    const installation = await rotatable();
    const before = await envFiles(installation);
    for (const script of [`${STUBS}\nconfirm_name=other\ncommand_rotate`, RESUME]) {
      const result = await installation.run(script, NONE);
      expect(result.code).not.toBe(0);
      expect(result.output).toMatch(/does not match|needs the instance's name typed/u);
      expect(await installation.exists("state/rotate")).toBe(false);
      expect(await installation.exists("etc/rotate")).toBe(false);
      expect(await installation.exists("calls")).toBe(false);
    }
    expect(await envFiles(installation)).toEqual(before);
  });
});

describe("rotate: refused before anything is staged", () => {
  const cases: Array<[string, string, string]> = [
    [
      "fenced",
      "printf 'state=fenced\\nat=2026-12-14T05:00:00Z\\n' >\"$WORK/state/fenced\"",
      "instance main is fenced",
    ],
    ["unfinished", 'rm "$WORK/state/steps/doctor"', "install has not finished"],
    ["unhealthy", ': >"$WORK/unhealthy"', "services are not all running and healthy"],
    [
      "superuser",
      'echo POSTGRES_PASSWORD=x >>"$WORK/etc/env/postgres.env"',
      "still holds the bootstrap superuser's password",
    ],
    [
      "another database",
      'sed -i "s|@postgres:5432/ekklesia$|@postgres:5432/other|" "$WORK/etc/env/audit.env"',
      "audit.env's EKKLESIA_SEALER_DATABASE_URL names another role, host or database",
    ],
    [
      "unpaired keys",
      'sed -i "s|^AWS_SECRET_ACCESS_KEY=.*|AWS_SECRET_ACCESS_KEY=other|" "$WORK/etc/env/object-storage.env"',
      "hold different storage keys",
    ],
    [
      "another installer",
      'echo "# changed" >>"$WORK/etc/compose/compose.yaml"',
      "rotate is run by the installer of the release installed",
    ],
    [
      "share not mounted",
      ': >"$WORK/mountinfo"',
      "the backup share is not mounted with encryption required",
    ],
    [
      "TLS material damaged",
      'rm "$WORK/etc/tls/postgres.crt"',
      "TLS material is not as it must be",
    ],
    [
      "a renewal not verified yet",
      ': >"$WORK/etc/tls/postgres.unverified"; : >"$WORK/etc/tls/postgres.renewal"',
      "the renewal of postgres is not verified yet, so the CA cannot be rotated",
    ],
  ];
  for (const [name, setup, message] of cases) {
    it(`when ${name}`, async () => {
      const installation = await rotatable();
      await installation.run(setup);
      const before = await envFiles(installation);
      const result = await installation.run(ROTATE, NONE);
      expect(result.code).not.toBe(0);
      expect(result.output).toContain(message);
      expect(await installation.exists("state/rotate")).toBe(false);
      expect(await installation.exists("etc/rotate")).toBe(false);
      expect(await installation.exists("calls")).toBe(false);
      expect(await envFiles(installation)).toEqual(before);
    });
  }

  it("when its answers file holds anything but the share's credentials", async () => {
    const installation = await rotatable();
    const result = await installation.run(ROTATE, {
      answers: { HOSTNAME: "ekklesia.example.org" },
    });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(
      "rotate reads only BACKUP_SHARE_CREDENTIALS from an answers file",
    );
    expect(await installation.exists("etc/rotate")).toBe(false);
  });
});

describe("rotate: interrupted, and finished by the next run", () => {
  it("changes nothing in service before the commit, and the next rotation stages a new set", async () => {
    const installation = await rotatable();
    const before = await envFiles(installation);
    const first = await installation.run(
      `${STUBS}\nconfirm_name=main\nEKKLESIA_INSTALL_FAULT=rotate:staged command_rotate`,
      NONE,
    );
    expect(first.code).not.toBe(0);
    expect(await installation.exists("state/rotate")).toBe(false);
    expect(await envFiles(installation)).toEqual(before);
    const staged = await installation.read("etc/rotate/env/ekklesia.env");
    // Not committed: nothing else is refused, and a new rotation asks again.
    const goesOn = await installation.run("refuse_rotating_instance && echo GOES-ON");
    expect(goesOn.output).toContain("GOES-ON");
    expect((await installation.run(RESUME, NONE)).code).not.toBe(0);
    const second = await installation.run(ROTATE, NONE);
    expect(second.code, second.output).toBe(0);
    const after = await installation.read("etc/env/ekklesia.env");
    expect(after).not.toBe(staged);
    expect(after).not.toBe(before.ekklesia);
  });

  it.each([
    "committed",
    "stopped",
    "files",
    "provisioned",
    "services",
    "trust",
    "backup",
    "recorded",
  ])("from the commit on, refuses every other command, and applies the committed set when it stopped at %s", async (point) => {
    const installation = await rotatable();
    const first = await installation.run(
      `${STUBS}\nconfirm_name=main\nEKKLESIA_INSTALL_FAULT=rotate:${point} command_rotate`,
      NONE,
    );
    expect(first.code, point).not.toBe(0);
    expect(await installation.exists("state/rotate"), point).toBe(true);
    const staged = await installation.read("etc/rotate/env/ekklesia.env");
    const refused = await installation.run("refuse_rotating_instance && echo GOES-ON");
    expect(refused.code, point).not.toBe(0);
    expect(refused.output, point).toContain(
      "instance main's credentials are being replaced (since ",
    );
    expect(refused.output, point).toContain("ekklesia-install rotate --instance main again");
    expect(refused.output, point).not.toContain("GOES-ON");
    // No name this time: the operator confirmed it once, and the rotation is committed.
    const second = await installation.run(RESUME, NONE);
    expect(second.code, `${point}: ${second.output}`).toBe(0);
    expect(second.output, point).toContain("did not finish. Finishing it:");
    expect(credentials(await installation.read("etc/env/ekklesia.env")), point).toBe(
      credentials(staged),
    );
    expect(await installation.exists("state/rotate"), point).toBe(false);
    expect(await installation.exists("etc/rotate"), point).toBe(false);
    expect(
      (await installation.lines("state/history")).filter((line) => line.startsWith("rotate ")),
      point,
    ).toHaveLength(1);
    expect(
      (await installation.run("restic_reaches data && restic_reaches anchors && echo REACHES"))
        .output,
      point,
    ).toContain("REACHES");
  });

  it("ended with only its staging left, it is finished: the next rotation is a new one", async () => {
    const installation = await rotatable();
    // Both end in the same second, as they can on a fast host: each is still recorded.
    const second = 'now_moment() { printf "2026-12-14T17:08:35Z"; }';
    const first = await installation.run(
      `${STUBS}\n${second}\nconfirm_name=main\nEKKLESIA_INSTALL_FAULT=rotate:ended command_rotate`,
      NONE,
    );
    expect(first.code).not.toBe(0);
    expect(await installation.exists("state/rotate")).toBe(false);
    expect(credentials(await installation.read("etc/env/ekklesia.env"))).toBe(
      credentials(await installation.read("etc/rotate/env/ekklesia.env")),
    );
    expect((await installation.run(RESUME, NONE)).code).not.toBe(0);
    const again = await installation.run(`${second}\n${ROTATE}`, NONE);
    expect(again.code, again.output).toBe(0);
    expect(await installation.exists("etc/rotate")).toBe(false);
    expect(
      (await installation.lines("state/history")).filter((line) => line.startsWith("rotate ")),
    ).toEqual(["rotate 2026-12-14T17:08:35Z", "rotate 2026-12-14T17:08:35Z"]);
  });

  it("records its history line exactly once, however an interruption fell around it", async () => {
    // An interruption after the journal says `recording`: the line made it into the history, or not.
    for (const appended of [true, false]) {
      const installation = await rotatable();
      const first = await installation.run(
        `${STUBS}\nconfirm_name=main\nEKKLESIA_INSTALL_FAULT=rotate:recorded command_rotate`,
        NONE,
      );
      expect(first.code).not.toBe(0);
      const line = (await installation.lines("state/history")).at(-1) ?? "";
      expect(line).toMatch(/^rotate /u);
      await installation.run(
        `sed -i '/^recorded=/d' "$(rotate_journal)"${appended ? "" : ' && sed -i "$ d" "$WORK/state/history"'}`,
      );
      const resumed = await installation.run(RESUME, NONE);
      expect(resumed.code, resumed.output).toBe(0);
      expect(
        (await installation.lines("state/history")).filter((entry) => entry === line),
        String(appended),
      ).toHaveLength(1);
    }
  });

  it("stages a whole new set when the committed one is gone or changed, and applies it whole", async () => {
    for (const damage of [
      'rm -rf "$WORK/etc/rotate"',
      'echo X=1 >>"$WORK/etc/rotate/env/audit.env"',
    ]) {
      const installation = await rotatable();
      const before = await envFiles(installation);
      const first = await installation.run(
        `${STUBS}\nconfirm_name=main\nEKKLESIA_INSTALL_FAULT=rotate:files command_rotate`,
        NONE,
      );
      expect(first.code, damage).not.toBe(0);
      await installation.run(damage);
      const second = await installation.run(RESUME, NONE);
      expect(second.code, `${damage}: ${second.output}`).toBe(0);
      expect(second.output, damage).toContain(
        "Its staged credentials are gone or changed; a new set takes their place, and is applied whole.",
      );
      const after = await envFiles(installation);
      for (const [file, key] of GENERATED) {
        expect(value(after[file], key), `${damage}: ${key}`).not.toBe(value(before[file], key));
      }
      expect(after.audit, damage).not.toContain("X=1");
      expect(value(after.ekklesia, "S3_SECRET_KEY")).toBe(
        value(after["object-storage"], "AWS_SECRET_ACCESS_KEY"),
      );
      expect(
        (await installation.run("restic_reaches data && restic_reaches anchors && echo REACHES"))
          .output,
        damage,
      ).toContain("REACHES");
    }
  });
});

describe("rotate: the backup share account's new credentials", () => {
  /** systemd: what it loads for a unit (its file, and drop-ins when the test adds them); the rest logged. */
  const SYSTEMCTL = [
    "#!/bin/sh",
    'if [ "$1" = show ]; then',
    "  for unit; do :; done",
    '  case "$2" in',
    '  --property=FragmentPath) if [ -f "$WORK/systemd/$unit" ]; then echo "$WORK/systemd/$unit"; else echo; fi ;;',
    '  --property=DropInPaths) cat "$WORK/dropins" 2>/dev/null || echo ;;',
    "  *) echo ;;",
    "  esac",
    "  exit 0",
    "fi",
    'printf "%s\\n" "$*" >>"$WORK/systemctl-calls"',
    '[ ! -e "$WORK/mount-fails" ]',
    "",
  ].join("\n");
  /** The destination step's unit and its claim, as it writes them. */
  const UNIT = [
    'systemd_directory="$WORK/systemd"; mkdir -p "$systemd_directory"',
    "if backup_configured; then",
    '  answers[BACKUP_SHARE]="$(recorded_backup share)"',
    '  printf "%s" "$(recorded_backup unit)" >"$(backup_unit_claim_file)"',
    '  backup_unit_content >"$systemd_directory/$(recorded_backup unit)"',
    "fi",
  ].join("\n");
  const UNIT_FILE = "systemd/state\\x2droot-.backup-main.mount";

  async function withShareCredentials(
    installation: Installation,
    name: string,
    password: string,
  ): Promise<string> {
    const file = path.join(installation.work, name);
    await writeFile(file, `username=backup\npassword=${password}\n`);
    await chmod(file, 0o600);
    await writeFile(path.join(installation.work, "bin", "systemctl"), SYSTEMCTL);
    await chmod(path.join(installation.work, "bin", "systemctl"), 0o755);
    const unit = await installation.run(UNIT);
    expect(unit.code, unit.output).toBe(0);
    return file;
  }

  /** The unit no longer this installation's, as each way it can stop being so. */
  const NOT_OURS: Array<[string, string, string]> = [
    [
      "rewritten by someone else",
      'printf "[Mount]\\nWhat=//elsewhere/share\\n" >"$WORK/systemd/$(recorded_backup unit)"',
      "is not one this installation wrote",
    ],
    [
      "changed after it was written",
      'sed -i "s|^What=.*|What=//elsewhere/share|" "$WORK/systemd/$(recorded_backup unit)"',
      "is not as this installation wrote it",
    ],
    [
      "claimed by no one",
      'rm -f "$(backup_unit_claim_file)"',
      "is not one this installation wrote",
    ],
    [
      "given a drop-in",
      'echo /etc/systemd/system/unit.d/override.conf >"$WORK/dropins"',
      "adds drop-ins to it; it was left as it is",
    ],
  ];

  it("are staged with the set, and the share mounted again with them, the backup service stopped first", async () => {
    const installation = await rotatable();
    const file = await withShareCredentials(
      installation,
      "new-share.credentials",
      "New-Passw0rd-1",
    );
    const result = await installation.run(ROTATE, {
      answers: { BACKUP_SHARE_CREDENTIALS: file },
    });
    expect(result.code, result.output).toBe(0);
    expect(await installation.read("etc/backup/share.credentials")).toBe(
      "username=backup\npassword=New-Passw0rd-1\n",
    );
    expect(await installation.mode("etc/backup/share.credentials")).toBe("600");
    expect(await installation.lines("systemctl-calls")).toEqual([
      "restart state\\x2droot-.backup-main.mount",
    ]);
    const calls = await installation.lines("calls");
    expect(calls.indexOf("backup-service stop")).toBeGreaterThan(
      calls.indexOf("up rotate --no-deps --force-recreate api audit"),
    );
    expect(result.output).toContain(
      "The backup share is mounted again, with the share account's new credentials.",
    );
    expect(result.output).not.toContain("The backup share account's password: change it");
    expect(await shown(installation, result.output)).not.toContain("New-Passw0rd-1");
  });

  it("refuses the credentials already in use, and refuses them without a backup share", async () => {
    const installation = await rotatable();
    const file = await withShareCredentials(installation, "same.credentials", "Share-Passw0rd-x9");
    const same = await installation.run(ROTATE, { answers: { BACKUP_SHARE_CREDENTIALS: file } });
    expect(same.code).not.toBe(0);
    expect(same.output).toContain("holds the share account's credentials already in use");
    expect(await installation.exists("etc/rotate")).toBe(false);

    const none = await rotatable(false);
    const given = await withShareCredentials(none, "new.credentials", "New-Passw0rd-1");
    const refused = await none.run(ROTATE, { answers: { BACKUP_SHARE_CREDENTIALS: given } });
    expect(refused.code).not.toBe(0);
    expect(refused.output).toContain("but instance main has no backup share");
  });

  it("refused by the share, are given again to the next run, which takes them in place of the staged ones", async () => {
    const installation = await rotatable();
    const wrong = await withShareCredentials(installation, "wrong.credentials", "Wrong-Passw0rd-1");
    await installation.run(': >"$WORK/mount-fails"');
    const first = await installation.run(ROTATE, { answers: { BACKUP_SHARE_CREDENTIALS: wrong } });
    expect(first.code).not.toBe(0);
    expect(first.output).toContain(
      "the backup share could not be mounted with the new credentials",
    );
    expect(await installation.exists("state/rotate")).toBe(true);
    const staged = await installation.read("etc/rotate/env/ekklesia.env");

    const right = await withShareCredentials(installation, "right.credentials", "Right-Passw0rd-2");
    await installation.run('rm -f "$WORK/mount-fails"');
    const second = await installation.run(RESUME, { answers: { BACKUP_SHARE_CREDENTIALS: right } });
    expect(second.code, second.output).toBe(0);
    expect(second.output).toContain(
      "The share account's credentials given take the place of the ones staged.",
    );
    expect(await installation.read("etc/backup/share.credentials")).toBe(
      "username=backup\npassword=Right-Passw0rd-2\n",
    );
    // The rest of the committed set is the one applied.
    expect(credentials(await installation.read("etc/env/ekklesia.env"))).toBe(credentials(staged));
  });

  it.each(
    NOT_OURS,
  )("are refused before anything is staged when the share's unit was %s", async (_name, change, refusal) => {
    const installation = await rotatable();
    const file = await withShareCredentials(installation, "new.credentials", "New-Passw0rd-1");
    const changed = await installation.run(change);
    expect(changed.code, changed.output).toBe(0);
    const before = await envFiles(installation);
    const result = await installation.run(ROTATE, {
      answers: { BACKUP_SHARE_CREDENTIALS: file },
    });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(refusal);
    expect(result.output).toContain("nothing was changed.");
    expect(await installation.exists("etc/rotate")).toBe(false);
    expect(await installation.exists("state/rotate")).toBe(false);
    expect(await installation.exists("systemctl-calls")).toBe(false);
    expect(await envFiles(installation)).toEqual(before);
    expect(await installation.read("etc/backup/share.credentials")).not.toContain("New-Passw0rd-1");
  });

  it("are refused before anything is staged when something else is mounted at the mount point", async () => {
    const installation = await rotatable();
    const file = await withShareCredentials(installation, "new.credentials", "New-Passw0rd-1");
    await installation.mount("cifs", "//elsewhere/share", "rw,seal,vers=3.1.1");
    const result = await installation.run(ROTATE, { answers: { BACKUP_SHARE_CREDENTIALS: file } });
    expect(result.code).not.toBe(0);
    expect(result.output).toContain("something this installation did not mount is mounted at");
    expect(result.output).toContain("it was left mounted, and nothing was changed.");
    expect(await installation.exists("state/rotate")).toBe(false);
    expect(await installation.exists("systemctl-calls")).toBe(false);
  });

  it("are not mounted again through a unit that stopped being this installation's after the commit", async () => {
    const installation = await rotatable();
    const wrong = await withShareCredentials(installation, "wrong.credentials", "Wrong-Passw0rd-1");
    await installation.run(': >"$WORK/mount-fails"');
    const first = await installation.run(ROTATE, { answers: { BACKUP_SHARE_CREDENTIALS: wrong } });
    expect(first.code).not.toBe(0);
    expect(await installation.lines("systemctl-calls")).toEqual([
      "restart state\\x2droot-.backup-main.mount",
    ]);
    await installation.run('rm -f "$WORK/mount-fails"');
    const unit = (await installation.read(UNIT_FILE)) ?? "";
    for (const [name, change, refusal] of NOT_OURS) {
      const changed = await installation.run(change);
      expect(changed.code, `${name}: ${changed.output}`).toBe(0);
      const resumed = await installation.run(RESUME, NONE);
      expect(resumed.code, name).not.toBe(0);
      expect(resumed.output, name).toContain(refusal);
      expect(resumed.output, name).toContain(
        "the share was not mounted again. The rotation is committed; run ekklesia-install rotate again",
      );
      // Neither restarted nor its backup service stopped again: the journal stays, and so does the refusal.
      expect(await installation.lines("systemctl-calls"), name).toEqual([
        "restart state\\x2droot-.backup-main.mount",
      ]);
      expect(await installation.exists("state/rotate"), name).toBe(true);
      // Put back as the installation wrote it.
      await writeFile(path.join(installation.work, UNIT_FILE), unit);
      await installation.run(
        'rm -f "$WORK/dropins"; printf "%s" "$(recorded_backup unit)" >"$(backup_unit_claim_file)"',
      );
    }
    const finished = await installation.run(RESUME, NONE);
    expect(finished.code, finished.output).toBe(0);
    expect(await installation.lines("systemctl-calls")).toEqual([
      "restart state\\x2droot-.backup-main.mount",
      "restart state\\x2droot-.backup-main.mount",
    ]);
    expect(await installation.exists("state/rotate")).toBe(false);
  });
});

describe("rotate: the backup repositories, after the backup service starts again", () => {
  /** The repository's identifier, as its config holds it in the fake backup service. */
  const CONFIG =
    '"$WORK/state-root/.backup/main/ekklesia-backups$(backup_repository_path "$REPOSITORY")/config"';

  it.each([
    "data",
    "anchors",
  ])("are the ones this installation made: a %s repository its new credentials open, with another identifier, stops it", async (repository) => {
    const installation = await rotatable();
    const read = await installation.run(`REPOSITORY=${repository}; cat ${CONFIG}`);
    const original = read.output.trim();
    expect(original).toMatch(/^[0-9a-f]{64}$/u);
    // Another repository in its place, which the same credentials open (restic's keys stay).
    const other = "b".repeat(64);
    await installation.run(`REPOSITORY=${repository}; printf %s ${other} >${CONFIG}`);
    const result = await installation.run(ROTATE, NONE);
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(`the ${repository} repository at /`);
    expect(result.output).toContain(
      "is not the one this installation made: its identifier differs from the recorded one",
    );
    expect(result.output).not.toContain("Rotated:");
    expect(await installation.exists("state/rotate")).toBe(true);
    expect(await installation.lines("calls")).not.toContain("doctor");

    // Its own repository back: the next run finishes the rotation.
    await installation.run(`REPOSITORY=${repository}; printf %s ${original} >${CONFIG}`);
    const finished = await installation.run(RESUME, NONE);
    expect(finished.code, finished.output).toBe(0);
    expect(finished.output).toContain(
      "both repositories open with them, and are this installation's.",
    );
    expect(await installation.exists("state/rotate")).toBe(false);
  });
});

describe("a rotation under way", () => {
  it("is refused by every command that refuses a fenced instance, right after that refusal", async () => {
    const whole = await readFile(SOURCE, "utf8");
    // rotate itself refuses a fenced instance, and finishes its own rotation.
    const own = whole.indexOf("\ncommand_rotate() {");
    const source = whole.slice(0, own) + whole.slice(whole.indexOf("\n}\n", own));
    const fenced =
      source.match(/^\s+(?:\[\[[^\n]*\]\] \|\| )?refuse_fenced_instance(?: moving)?$/gmu) ?? [];
    const paired =
      source.match(
        /^(\s+)((?:\[\[[^\n]*\]\] \|\| )?)refuse_fenced_instance(?: moving)?\n(?:\1\2refuse_upgrading_instance\n)?\1\2refuse_rotating_instance(?: "\$@")?$/gmu,
      ) ?? [];
    // Every call: install, configure, backup, maintenance, tunnel-provision, ca-rotate, certificates,
    // proxy-client (but list), the backup share's checks (which say when it is their own work that is
    // under way) and the upgrade, after the refusal of an upgrade under way where there is one.
    expect(fenced.length).toBeGreaterThanOrEqual(12);
    expect(paired).toHaveLength(fenced.length);
    const body = (name: string) => {
      const start = whole.indexOf(`\n${name}() {`);
      expect(start, name).toBeGreaterThan(0);
      return whole.slice(start, whole.indexOf("\n}\n", start));
    };
    // Rotate refuses an upgrade under way, as the upgrade refuses a rotation under way.
    expect(body("command_rotate")).toContain(
      "refuse_fenced_instance\n  refuse_upgrading_instance\n",
    );
    expect(body("command_upgrade")).toContain(
      "refuse_fenced_instance\n  refuse_rotating_instance\n",
    );
    // Fence and discard go on (a compromise does not wait for a rotation); status reads it.
    for (const name of ["command_fence", "command_discard", "command_status", "command_rotate"]) {
      expect(body(name), name).not.toContain("refuse_rotating_instance");
    }
    expect(body("command_status")).toContain(
      'say "Credentials:   being replaced since $(recorded_rotation started), INTERRUPTED: run ekklesia-install rotate again to finish it',
    );
  });

  it("refuses with where it stands", async () => {
    const installation = await Installation.create();
    expect((await installation.run("refuse_rotating_instance && echo GOES-ON")).output).toContain(
      "GOES-ON",
    );
    await installation.run(
      "printf 'started=2026-12-14T17:00:00Z\\nstaged=sha256:x\\n' >\"$WORK/state/rotate\"",
    );
    const result = await installation.run("refuse_rotating_instance && echo GOES-ON");
    expect(result.code).not.toBe(0);
    expect(result.output).toContain(
      "instance main's credentials are being replaced (since 2026-12-14T17:00:00Z), and that rotation has not finished",
    );
  });
});

describe("the rotate command", () => {
  it("takes rotate as a command, with --confirm, and lists it in the usage", async () => {
    const installation = await Installation.create();
    const usage = await installation.run("main rotate --bogus");
    expect(usage.code).toBe(64);
    expect(usage.output).toContain(
      "ekklesia-install rotate  [--answers FILE] [--instance NAME] [--confirm NAME]",
    );
    const source = await readFile(SOURCE, "utf8");
    expect(source).toContain("  rotate) command_rotate ;;");
    expect(source).toMatch(/"\$command" == rotate \|\|/u);
  });

  it("generates the set from the one list the install's secrets step also writes and checks", async () => {
    const source = await readFile(SOURCE, "utf8");
    const body = (name: string) => {
      const start = source.indexOf(`\n${name}() {`);
      return source.slice(start, source.indexOf("\n}\n", start));
    };
    for (const name of ["act_secrets", "verify_secrets", "rotate_stage", "rotate_ready"]) {
      expect(body(name), name).toContain('"${GENERATED_CREDENTIALS[@]}"');
    }
    const installation = await Installation.create();
    const listed = await installation.run('printf "%s\\n" "${GENERATED_CREDENTIALS[@]}"');
    expect(
      listed.output
        .trim()
        .split("\n")
        .map((line) => line.split(" ").slice(0, 2)),
    ).toEqual(GENERATED);
  });
});
