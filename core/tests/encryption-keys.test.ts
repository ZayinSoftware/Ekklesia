import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { CORE_PERMISSION_DECLARATIONS } from "../src/authorization/index.js";
import { type EncryptionReading, encryptionChecks } from "../src/diagnostics/index.js";
import {
  type EncryptionSetup,
  encryptionActivationFor,
  missingRootKeyPrerequisites,
  NO_ENCRYPTION_SETUP,
} from "../src/encryption/activation.js";
import { type EncryptionDiagnosis, NOTHING_ENCRYPTED } from "../src/encryption/diagnosis.js";
import * as encryption from "../src/encryption/index.js";
import { createLocalKeyProvider } from "../src/encryption/local-provider.js";
import {
  EncryptionKeyFileError,
  formatRootKeyFile,
  parseEncryptionKeyDirectory,
  rootKeyFingerprint,
} from "../src/encryption/root-key-file.js";
import { loadHostConfiguration } from "../src/host/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repository = path.join(here, "..", "..");
const directories: string[] = [];

async function keyDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "ekklesia-encryption-keys-"));
  await chmod(directory, 0o700);
  directories.push(directory);
  return directory;
}

async function writeKey(directory: string, name: string, content: string, mode = 0o600) {
  await writeFile(path.join(directory, name), content, { mode });
  await chmod(path.join(directory, name), mode);
}

async function codeOf(run: Promise<unknown>): Promise<string> {
  try {
    await run;
  } catch (error) {
    expect(error).toBeInstanceOf(EncryptionKeyFileError);
    return (error as EncryptionKeyFileError).code;
  }
  return "none";
}

afterEach(async () => {
  for (const directory of directories.splice(0)) {
    await rm(directory, { force: true, recursive: true });
  }
});

const READY: EncryptionSetup = {
  activated: true,
  keySetBackupRecorded: true,
  recoveryKitCopies: 2,
  signingKeyRecorded: true,
};

describe("activation (Stage 2 plan decision D5, task 50)", () => {
  it("is inactive in production until it is recorded, and active in development", () => {
    expect(encryptionActivationFor("production")).toEqual({
      active: false,
      reason: "not-activated",
    });
    expect(encryptionActivationFor("production", { ...READY, activated: false }).active).toBe(
      false,
    );
    expect(encryptionActivationFor("production", READY)).toEqual({
      active: true,
      basis: "recorded",
    });
    expect(encryptionActivationFor("development")).toEqual({
      active: true,
      basis: "development",
    });
  });

  it("treats every environment but development as production, tests of a deployment included", () => {
    for (const NODE_ENV of [undefined, "", "production", "test", "Development", "dev"]) {
      const { environment } = loadHostConfiguration({ NODE_ENV });
      expect(encryptionActivationFor(environment).active, String(NODE_ENV)).toBe(false);
    }
  });

  it("allows no root key in production until all three records exist", () => {
    expect(missingRootKeyPrerequisites("production", NO_ENCRYPTION_SETUP)).toEqual([
      "recovery-kit-copies",
      "key-set-backup",
      "signing-key",
    ]);
    expect(missingRootKeyPrerequisites("production", { ...READY, recoveryKitCopies: 1 })).toEqual([
      "recovery-kit-copies",
    ]);
    expect(
      missingRootKeyPrerequisites("production", { ...READY, keySetBackupRecorded: false }),
    ).toEqual(["key-set-backup"]);
    expect(
      missingRootKeyPrerequisites("production", { ...READY, signingKeyRecorded: false }),
    ).toEqual(["signing-key"]);
    expect(missingRootKeyPrerequisites("production", READY)).toEqual([]);
    expect(missingRootKeyPrerequisites("development", NO_ENCRYPTION_SETUP)).toEqual([]);
  });
});

describe("the root key's file (ADR 0081 §4)", () => {
  const key = Buffer.alloc(32, 7);

  it("describes, wraps, and unwraps with a good file, and never shows the key", async () => {
    const directory = await keyDirectory();
    await writeKey(directory, "root-1.key", formatRootKeyFile(1, key));
    await writeKey(directory, "notes.txt", "not a key", 0o644);
    const provider = createLocalKeyProvider(directory);
    expect(await provider.describe()).toEqual([
      { fingerprint: rootKeyFingerprint(key), version: 1 },
    ]);
    const aad = Buffer.from("place");
    const wrapped = await provider.wrap(1, Buffer.alloc(32, 9), aad);
    expect(await provider.unwrap(1, wrapped, aad)).toEqual(Buffer.alloc(32, 9));
    const shown = inspect([provider, await provider.describe()], { depth: 9, showHidden: true });
    expect(shown).not.toContain(key.toString("base64url"));
    expect(shown).not.toContain(key.toString("hex"));
    expect(shown).not.toContain(directory);
  });

  it("refuses a file or directory anyone else could read, and a link", async () => {
    const directory = await keyDirectory();
    const provider = createLocalKeyProvider(directory);
    expect(await provider.describe()).toEqual([]);

    await writeKey(directory, "root-1.key", formatRootKeyFile(1, key), 0o640);
    expect(await codeOf(provider.describe())).toBe("ENCRYPTION_ROOT_KEY_UNSAFE");
    await chmod(path.join(directory, "root-1.key"), 0o400);
    expect(await provider.describe()).toHaveLength(1);

    await chmod(directory, 0o750);
    expect(await codeOf(provider.describe())).toBe("ENCRYPTION_KEY_DIRECTORY_UNSAFE");
    await chmod(directory, 0o700);

    const linked = await keyDirectory();
    await symlink(path.join(directory, "root-1.key"), path.join(linked, "root-1.key"));
    expect(await codeOf(createLocalKeyProvider(linked).describe())).toBe(
      "ENCRYPTION_ROOT_KEY_UNSAFE",
    );
    await symlink(directory, path.join(linked, "keys"));
    expect(await codeOf(createLocalKeyProvider(path.join(linked, "keys")).describe())).toBe(
      "ENCRYPTION_KEY_DIRECTORY_UNSAFE",
    );
    await mkdir(path.join(linked, "root-2.key"), { mode: 0o700 });
    await rm(path.join(linked, "root-1.key"));
    expect(await codeOf(createLocalKeyProvider(linked).describe())).toBe(
      "ENCRYPTION_ROOT_KEY_UNSAFE",
    );
  });

  it("tells a missing key from a damaged one", async () => {
    const directory = await keyDirectory();
    const provider = createLocalKeyProvider(directory);
    expect(await codeOf(provider.wrap(1, key, Buffer.alloc(0)))).toBe(
      "ENCRYPTION_ROOT_KEY_MISSING",
    );
    expect(await codeOf(createLocalKeyProvider(path.join(directory, "none")).describe())).toBe(
      "ENCRYPTION_KEY_DIRECTORY_MISSING",
    );
    const good = formatRootKeyFile(1, key);
    const damaged = [
      "",
      good.slice(0, -4),
      good.replace("Bw", "Cw"),
      good.replace("version: 1", "version: 2"),
      `${good}extra\n`,
      `${good}${" ".repeat(2_000)}`,
      formatRootKeyFile(2, key),
    ];
    for (const content of damaged) {
      await writeKey(directory, "root-1.key", content);
      expect(await codeOf(provider.describe()), JSON.stringify(content)).toBe(
        "ENCRYPTION_ROOT_KEY_DAMAGED",
      );
    }
  });

  it("accepts only an absolute, normalized directory path, and never repeats a bad one", () => {
    expect(parseEncryptionKeyDirectory("/var/lib/keys")).toBe("/var/lib/keys");
    for (const value of ["", "/", "keys", "./keys", "/a/../b", "/a/", "/a//b", "/a\nb"]) {
      let caught: unknown;
      try {
        parseEncryptionKeyDirectory(value);
      } catch (error) {
        caught = error;
      }
      expect(caught, JSON.stringify(value)).toEqual(
        expect.objectContaining({ code: "ENCRYPTION_KEY_DIRECTORY_INVALID" }),
      );
      if (value.length > 1) expect((caught as Error).message).not.toContain(value);
    }
  });
});

/** Every source file a source file reaches through relative and `@ekklesia/core/*` imports. */
async function reachableFrom(entry: string): Promise<ReadonlySet<string>> {
  const coreSource = path.join(repository, "core", "src");
  const seen = new Set<string>();
  const queue = [entry];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const source = await readFile(file, "utf8");
    for (const [, specifier] of source.matchAll(/(?:from|import)\s*\(?\s*"([^"]+)"/gu)) {
      if (specifier?.startsWith(".")) {
        queue.push(path.resolve(path.dirname(file), specifier.replace(/\.js$/u, ".ts")));
      } else if (specifier === "@ekklesia/core") {
        queue.push(path.join(coreSource, "index.ts"));
      } else if (specifier?.startsWith("@ekklesia/core/")) {
        queue.push(path.join(coreSource, specifier.slice("@ekklesia/core/".length), "index.ts"));
      }
    }
  }
  return seen;
}

describe("who can make a root key (ADR 0081 §4)", () => {
  const rootKeyModule = path.join(repository, "core", "src", "encryption", "root-key.ts");

  it("only its host command: never the API, Doctor, or another command", async () => {
    const api = await reachableFrom(path.join(repository, "apps", "api", "src", "server.ts"));
    // The walk really covers the API's encryption, or its answer would mean nothing.
    expect(api).toContain(path.join(repository, "core", "src", "encryption", "keyring.ts"));
    expect(api).not.toContain(rootKeyModule);
    for (const command of [
      "doctor.ts",
      "audit-worker.ts",
      "apply-migrations.ts",
      "encryption-domain-key.ts",
      "encryption-ledger.ts",
    ]) {
      expect(
        await reachableFrom(path.join(repository, "core", "src", "cli", command)),
      ).not.toContain(rootKeyModule);
    }
    expect(
      await reachableFrom(path.join(repository, "core", "src", "cli", "encryption-root-key.ts")),
    ).toContain(rootKeyModule);
  });

  it("nothing exported takes a key, and no permission is about one (ADR 0081 §11)", () => {
    // What the package gives a caller: no way in for key material, so no end-to-end key can be
    // handed to platform encryption to keep.
    expect(Object.keys(encryption).filter((name) => /wrap|import|createRoot/iu.test(name))).toEqual(
      [],
    );
    expect(
      CORE_PERMISSION_DECLARATIONS.map((declaration) => declaration.id).filter((id) =>
        /chat|mls|key|decrypt/iu.test(id),
      ),
    ).toEqual([]);
  });
});

describe("Doctor's encryption checks", () => {
  const fingerprint = "ab".repeat(32);
  const held = { fingerprint, state: "held", version: 1 } as const;
  const whole = {
    copiesMatch: true,
    copyAltered: false,
    destroyedKeys: 2,
    head: { hash: "cd".repeat(32), seq: 2 },
    state: "verified",
    toDestroyAgain: 0,
    unsealedRecords: 0,
  } as const;
  const read = (diagnosis: Partial<EncryptionDiagnosis>): EncryptionReading => ({
    diagnosis: { ...NOTHING_ENCRYPTED, ...diagnosis },
    kind: "read",
  });
  const statuses = (
    reading: EncryptionReading,
    environment: "development" | "production" = "production",
  ) =>
    Object.fromEntries(
      encryptionChecks(reading, { environment, protectedLevels: "Levels." }).map((check) => [
        check.id,
        `${check.status}: ${check.summary}`,
      ]),
    );

  it("passes on an installation that encrypts nothing, before and after the migration", () => {
    for (const reading of [read({}), { kind: "not-installed" } as const]) {
      expect(statuses(reading)).toEqual({
        "encryption.keys": "pass: No encryption keys",
        "encryption.kit": "pass: No recovery kit needed",
        "encryption.ledger": "pass: No destroyed-key ledger yet",
        "encryption.provider": "pass: No root key, and nothing encrypted",
        "security.encryption": "pass: Encryption not activated",
      });
    }
  });

  it("passes with a usable root key, sound keys, a whole ledger, and two copies of the kit", () => {
    expect(
      statuses(read({ dataKeys: 3, domainKeys: 1, ledger: whole, root: held, setup: READY })),
    ).toEqual({
      "encryption.keys": "pass: Encryption keys verified",
      "encryption.kit": "pass: Recovery kit recorded",
      "encryption.ledger": "pass: Destroyed-key ledger verified",
      "encryption.provider": "pass: Root key held by this host",
      "security.encryption": "pass: Encryption activated",
    });
  });

  it("fails, with a next step that is never a new key, when the root key cannot be used", () => {
    for (const reason of [
      "not-configured",
      "provider-unavailable",
      "root-mismatch",
      "root-missing",
    ] as const) {
      const checks = encryptionChecks(
        read({
          dataKeys: 1,
          domainKeys: 1,
          root: { code: undefined, fingerprint, reason, state: "unusable", version: 1 },
          setup: READY,
        }),
        { environment: "production", protectedLevels: "Levels." },
      );
      const provider = checks.find((check) => check.id === "encryption.provider");
      expect(provider?.status).toBe("failure");
      expect(provider?.details).toHaveLength(3);
      expect(provider?.details[2]).toContain("Never create another root key");
      expect(checks.find((check) => check.id === "encryption.keys")?.status).toBe("skipped");
      expect(JSON.stringify(checks)).not.toContain(fingerprint);
    }
  });

  it("fails on a damaged key, an activation without a key, and warns without two kit copies", () => {
    expect(
      statuses(
        read({ damagedDomains: ["module:people:person.contact"], root: held, setup: READY }),
      )["encryption.keys"],
    ).toBe("failure: Encryption keys damaged");
    expect(statuses(read({ setup: READY }))["encryption.provider"]).toBe(
      "failure: Encryption is activated without a root key",
    );
    expect(
      statuses(read({ root: held, setup: { ...READY, recoveryKitCopies: 1 } }))["encryption.kit"],
    ).toBe("warning: Recovery kit copies missing");
    expect(statuses(read({ root: held }), "development")["encryption.kit"]).toBe(
      "pass: No recovery kit needed",
    );
  });

  it("fails, with what to do, while the ledger of destroyed keys cannot be trusted", () => {
    const ledgerCheck = (ledger: EncryptionDiagnosis["ledger"]) =>
      encryptionChecks(read({ ledger, root: held, setup: READY }), {
        environment: "production",
        protectedLevels: "Levels.",
      }).find((check) => check.id === "encryption.ledger");
    for (const state of ["missing", "behind", "forked", "altered"] as const) {
      const check = ledgerCheck({ file: "missing", head: whole.head, missingThrough: 5, state });
      expect(check).toMatchObject({
        status: "failure",
        summary: "Destroyed-key ledger not trusted: encrypted data unavailable",
      });
      expect(check?.details.join(" ")).toContain("--copy <file>");
      expect(check?.details.join(" ")).toContain("Entries through 5 are known to have existed.");
      expect(check?.details.at(-1)).toContain("--accept-gap");
    }
    expect(ledgerCheck({ code: "ENCRYPTION_LEDGER_UNSAFE", state: "unreadable" })).toMatchObject({
      status: "failure",
      summary: "Destroyed-key ledger unreadable",
    });
  });

  it("warns while keys wait to be destroyed, and only names a legal hold", () => {
    const of = (diagnosis: Partial<EncryptionDiagnosis>) =>
      encryptionChecks(read({ ledger: whole, root: held, setup: READY, ...diagnosis }), {
        environment: "production",
        protectedLevels: "Levels.",
      }).find((check) => check.id === "encryption.ledger");
    expect(of({ ledger: { ...whole, copiesMatch: false } })?.status).toBe("warning");
    const restored = of({ ledger: { ...whole, toDestroyAgain: 3 } });
    expect(restored?.status).toBe("warning");
    expect(restored?.details[0]).toBe(
      "A restored database holds 3 keys that were destroyed. The next start destroys them again.",
    );
    expect(of({ destructions: { held: 0, overdue: 1, pending: 1 } })?.status).toBe("warning");
    // Asked for a moment ago, or held: neither is anything to act on.
    expect(of({ destructions: { held: 0, overdue: 0, pending: 1 } })?.status).toBe("pass");
    const kept = of({ destructions: { held: 2, overdue: 0, pending: 0 } });
    expect(kept?.status).toBe("pass");
    expect(kept?.details).toContain("A legal hold keeps the keys of 2 deletions.");
  });

  it("says when somebody else wrote to the ledger's copies, and that no key was destroyed for it", () => {
    const of = (ledger: EncryptionDiagnosis["ledger"]) =>
      encryptionChecks(read({ ledger, root: held, setup: READY }), {
        environment: "production",
        protectedLevels: "Levels.",
      }).find((check) => check.id === "encryption.ledger");
    const file = of({
      file: "altered",
      head: whole.head,
      missingThrough: undefined,
      state: "altered",
    });
    expect(file?.details[0]).toBe(
      "The ledger's file holds an entry this installation did not write. No key was destroyed because of it. Find out who could write to the key directory.",
    );
    const copy = of({ ...whole, copiesMatch: false, copyAltered: true });
    expect(copy?.status).toBe("warning");
    expect(copy?.details[0]).toBe(
      "The database's copy holds an entry this installation did not write. No key was destroyed because of it, and the next start replaces the copy. Find out who could write to the database.",
    );
    expect(copy?.details.join(" ")).not.toContain("A copy is behind");
    const records = of({ ...whole, unsealedRecords: 2 });
    expect(records?.status).toBe("warning");
    expect(records?.details[0]).toBe(
      "2 audit records of a destroyed key were not made by this installation, and count for nothing. Find out who could write to the database.",
    );
    // Without the root key nothing can be told apart, and the check of the root key says so.
    expect(of({ state: "unchecked" })?.status).toBe("skipped");
  });

  it("skips what it could not read, and fails only when the read itself failed", () => {
    expect(
      new Set(Object.values(statuses({ kind: "not-read" })).map((s) => s.split(":")[0])),
    ).toEqual(new Set(["skipped"]));
    expect(statuses({ kind: "unreadable" })["security.encryption"]).toBe(
      "failure: Encryption state unavailable",
    );
  });
});
