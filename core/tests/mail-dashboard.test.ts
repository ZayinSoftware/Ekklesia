import { randomUUID } from "node:crypto";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createDashboardMailProvider,
  dashboardMailBlockOf,
  inspectMailDirectory,
  MAIL_DOCUMENT_FILE,
  MAIL_NEXT_FILE,
  MAIL_PENDING_FILE,
  MailConfigError,
  MailDirectoryError,
  MailDocumentError,
  MailError,
  mailInternalHosts,
  parseMailDocument,
  parseMailPendingChange,
  readMailFile,
  removeMailFile,
  resolveMailDirectorySetting,
  resolveMailSource,
  serializeMailDocument,
  serializeMailPendingChange,
  validateMailMessage,
  validateMailSettings,
  writeMailFile,
} from "../src/mail/index.js";

/**
 * Dashboard mail's files, source, and provider without a database (ADR 0107). The transition
 * protocol itself, which needs PostgreSQL, is `mail-transitions.integration.ts`.
 */

const SETTINGS = Object.freeze({
  fromAddress: "office@example.org",
  host: "relay.example.org",
  password: "relay-secret",
  port: 587,
  security: "starttls" as const,
  username: "office@example.org",
});

const directories: string[] = [];

async function directory(mode = 0o700): Promise<string> {
  const created = await mkdtemp(path.join(tmpdir(), "ekklesia-mail-unit-"));
  directories.push(created);
  await chmod(created, mode);
  return created;
}

afterEach(async () => {
  for (const created of directories.splice(0)) {
    await chmod(created, 0o700).catch(() => undefined);
    await rm(created, { force: true, recursive: true });
  }
});

describe("the mail document and the pending change", () => {
  it("round-trips a document and refuses anything it does not define", () => {
    const revision = randomUUID();
    const text = serializeMailDocument({ revision, settings: SETTINGS });
    expect(parseMailDocument(text)).toEqual({ revision, settings: SETTINGS });

    const value = JSON.parse(text) as Record<string, unknown>;
    for (const changed of [
      { ...value, extra: true },
      { ...value, format: 2 },
      { ...value, revision: "not-a-revision" },
      { ...value, settings: { ...SETTINGS, security: "plaintext" } },
      { ...value, settings: { ...SETTINGS, port: 0 } },
      { ...value, settings: { ...SETTINGS, unknown: "x" } },
      { ...value, settings: { ...SETTINGS, password: undefined } },
    ]) {
      expect(() => parseMailDocument(JSON.stringify(changed))).toThrow(MailDocumentError);
    }
    expect(() => parseMailDocument("{")).toThrow(MailDocumentError);
    expect(() => parseMailDocument(" ".repeat(17 * 1024))).toThrow(MailDocumentError);
  });

  it("names a fixed code and never a value", () => {
    try {
      parseMailDocument(
        JSON.stringify({ format: 1, revision: randomUUID(), settings: SETTINGS, x: 1 }),
      );
    } catch (error) {
      expect(error).toBeInstanceOf(MailDocumentError);
      expect(String((error as Error).message)).not.toMatch(/relay|secret|office/u);
      expect((error as Error).stack).not.toContain("at ");
    }
  });

  it("refuses plaintext for Dashboard mail in every environment", () => {
    expect(() => validateMailSettings({ ...SETTINGS, security: "plaintext" })).toThrow(
      MailConfigError,
    );
  });

  it("keeps the transaction id with or without the database's identity, never the identity alone", () => {
    const base = {
      changeId: randomUUID(),
      fromRevision: null,
      kind: "configure" as const,
      target: SETTINGS,
    };
    const identity = { databaseOid: 16384, systemIdentifier: "7715282487853065266", timeline: 1 };
    for (const change of [
      base,
      { ...base, intentXid: "812" },
      { ...base, database: identity, intentXid: "812" },
    ]) {
      expect(parseMailPendingChange(serializeMailPendingChange(change))).toEqual(change);
    }
    const value = JSON.parse(serializeMailPendingChange(base)) as Record<string, unknown>;
    for (const changed of [
      { ...value, database: identity },
      { ...value, intentXid: "-1" },
      { ...value, intentXid: 812 },
      { ...value, kind: "clear" },
      { ...value, kind: "drop" },
      { ...value, target: null },
    ]) {
      expect(
        () => parseMailPendingChange(JSON.stringify(changed)),
        JSON.stringify(changed),
      ).toThrow(MailDocumentError);
    }
    const clear = { ...base, kind: "clear" as const, target: null };
    expect(parseMailPendingChange(serializeMailPendingChange(clear))).toEqual(clear);
  });
});

describe("the mail directory (D2, D8)", () => {
  it("reads an empty directory that isn't prepared as uninitialized, and nothing else", async () => {
    const empty = await directory(0o755);
    expect(await inspectMailDirectory(empty)).toEqual({ kind: "uninitialized" });

    const held = await directory(0o755);
    await writeFile(path.join(held, MAIL_DOCUMENT_FILE), "{}", { mode: 0o600 });
    expect(await inspectMailDirectory(held)).toEqual({
      code: "MAIL_DIRECTORY_MODE",
      kind: "fault",
    });
    expect(await inspectMailDirectory(path.join(held, "missing"))).toEqual({
      code: "MAIL_DIRECTORY_MISSING",
      kind: "fault",
    });
    expect(await inspectMailDirectory(empty, { uid: (process.getuid?.() ?? 0) + 1 })).toEqual({
      kind: "uninitialized",
    });
  });

  it("refuses a link, a foreign entry, and a file with the wrong mode or more than one link", async () => {
    const target = await directory();
    const linked = path.join(await directory(), "mail");
    await symlink(target, linked);
    expect(await inspectMailDirectory(linked)).toEqual({
      code: "MAIL_DIRECTORY_NOT_DIRECTORY",
      kind: "fault",
    });

    const foreign = await directory();
    await writeFile(path.join(foreign, "notes.txt"), "x", { mode: 0o600 });
    expect(await inspectMailDirectory(foreign)).toMatchObject({
      code: "MAIL_DIRECTORY_UNEXPECTED_ENTRY",
    });

    const loose = await directory();
    await writeFile(path.join(loose, MAIL_DOCUMENT_FILE), "{}", { mode: 0o644 });
    await chmod(path.join(loose, MAIL_DOCUMENT_FILE), 0o644);
    expect(await inspectMailDirectory(loose)).toMatchObject({ code: "MAIL_FILE_MODE" });

    const twice = await directory();
    await writeFile(path.join(twice, MAIL_DOCUMENT_FILE), "{}", { mode: 0o600 });
    await link(path.join(twice, MAIL_DOCUMENT_FILE), path.join(twice, MAIL_PENDING_FILE));
    expect(await inspectMailDirectory(twice)).toMatchObject({ code: "MAIL_FILE_LINKS" });

    const linkedFile = await directory();
    await symlink("/etc/hostname", path.join(linkedFile, MAIL_DOCUMENT_FILE));
    expect(await inspectMailDirectory(linkedFile)).toMatchObject({
      code: "MAIL_FILE_NOT_REGULAR",
    });
    await expect(readMailFile(linkedFile, MAIL_DOCUMENT_FILE)).rejects.toMatchObject({
      code: "MAIL_FILE_NOT_REGULAR",
    });

    const nested = await directory();
    await mkdir(path.join(nested, MAIL_PENDING_FILE));
    expect(await inspectMailDirectory(nested)).toMatchObject({ code: "MAIL_FILE_NOT_REGULAR" });
  });

  it("writes atomically with mode 600 and leaves no temporary file behind", async () => {
    const mail = await directory();
    await writeMailFile(mail, MAIL_DOCUMENT_FILE, "first\n");
    await writeMailFile(mail, MAIL_DOCUMENT_FILE, "second\n");
    expect(await readFile(path.join(mail, MAIL_DOCUMENT_FILE), "utf8")).toBe("second\n");
    expect(((await stat(path.join(mail, MAIL_DOCUMENT_FILE))).mode & 0o777).toString(8)).toBe(
      "600",
    );
    expect(await readdir(mail)).toEqual([MAIL_DOCUMENT_FILE]);

    await expect(
      writeMailFile(mail, MAIL_DOCUMENT_FILE, "third\n", {
        afterTemporarySynced: async () => {
          throw new Error("interrupted");
        },
      }),
    ).rejects.toThrow("interrupted");
    expect(await readFile(path.join(mail, MAIL_DOCUMENT_FILE), "utf8")).toBe("second\n");
    expect(await readdir(mail)).toEqual([MAIL_DOCUMENT_FILE]);
  });

  it("removes only the exact expected file, after its checks", async () => {
    const mail = await directory();
    await writeFile(path.join(mail, MAIL_NEXT_FILE), "partial", { mode: 0o600 });
    expect(await removeMailFile(mail, MAIL_NEXT_FILE)).toBe(true);
    expect(await removeMailFile(mail, MAIL_NEXT_FILE)).toBe(false);

    await writeFile(path.join(mail, MAIL_NEXT_FILE), "partial", { mode: 0o644 });
    await chmod(path.join(mail, MAIL_NEXT_FILE), 0o644);
    await expect(removeMailFile(mail, MAIL_NEXT_FILE)).rejects.toBeInstanceOf(MailDirectoryError);
    expect(await readdir(mail)).toEqual([MAIL_NEXT_FILE]);
  });

  it("accepts only an absolute, normalized directory setting", () => {
    expect(resolveMailDirectorySetting(undefined)).toBeUndefined();
    expect(resolveMailDirectorySetting("/var/lib/ekklesia/mail")).toBe("/var/lib/ekklesia/mail");
    for (const value of [
      "",
      "mail",
      "./mail",
      "/var/lib/../mail",
      "/var/lib/mail/",
      "/",
      "/a\nb",
    ]) {
      expect(() => resolveMailDirectorySetting(value), JSON.stringify(value)).toThrow(
        MailDirectoryError,
      );
    }
  });
});

describe("the mail source (D4, D5)", () => {
  const hostConfig = {
    fromAddress: "server@example.org",
    host: "smtp.example.org",
    port: 587,
    security: "starttls" as const,
  };
  const store = (authorize: () => Promise<unknown>) => ({ authorize }) as never;

  it("always prefers the server's settings, whatever Dashboard mail holds", () => {
    const dashboard = {
      internalHosts: [],
      store: store(async () => {
        throw new Error("never asked");
      }),
    };
    expect(resolveMailSource({ dashboard, host: hostConfig }).source).toBe("host");
    expect(resolveMailSource({ dashboard, host: undefined }).source).toBe("dashboard");
    expect(resolveMailSource({ dashboard: undefined, host: undefined })).toEqual({
      provider: undefined,
      source: "none",
    });
  });

  it("refuses before connecting whenever the gate refuses, naming why for diagnostics", async () => {
    const authorize = vi.fn(async () => ({ reason: "unconfirmed", usable: false }));
    const lookup = vi.fn(async () => {
      throw new Error("never resolved");
    });
    const provider = createDashboardMailProvider({
      internalHosts: [],
      lookup,
      store: store(authorize),
    });
    const message = validateMailMessage({ subject: "Hello", text: "Hi", to: "a@example.org" });
    const failure = await provider.send(message).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(MailError);
    expect((failure as MailError).code).toBe("MAIL_NOT_CONFIGURED");
    expect(dashboardMailBlockOf(failure)).toBe("unconfirmed");
    expect(lookup).not.toHaveBeenCalled();
    // Asked again for every message: nothing is cached.
    await provider.send(message).catch(() => undefined);
    expect(authorize).toHaveBeenCalledTimes(2);
  });

  it("uses the installation's name as the sender only when it is a valid display name", async () => {
    const seen: (string | undefined)[] = [];
    const lookup = vi.fn(async () => {
      throw Object.assign(new Error("stop"), { code: "ENOTFOUND" });
    });
    for (const name of [
      async () => "Grace Church",
      async () => 'The "Quoted" Church',
      async () => "x".repeat(200),
      async () => {
        throw new Error("INSTALLATION_READ_FAILED");
      },
    ]) {
      const provider = createDashboardMailProvider({
        internalHosts: [],
        lookup,
        senderName: name,
        store: store(async () => ({
          config: {
            fromAddress: "office@example.org",
            host: "relay.example.org",
            port: 587,
            security: "starttls",
          },
          revision: randomUUID(),
          usable: true,
        })),
      });
      // The send fails at name resolution, after the configuration was built: what matters is that
      // a bad name never failed it earlier.
      const error = await provider
        .send(validateMailMessage({ subject: "Hello", text: "Hi", to: "a@example.org" }))
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(MailError);
      expect((error as MailError).code).not.toBe("MAIL_NOT_CONFIGURED");
      seen.push(String((error as MailError).code));
    }
    expect(seen).toHaveLength(4);
  });

  it("derives the internal hosts from the deployment's own settings", () => {
    expect(
      mailInternalHosts({
        databaseUrl: "postgresql://ekklesia:secret@postgres:5432/ekklesia",
        storageEndpoint: "https://object-storage:9000",
      }),
    ).toEqual(["postgres", "object-storage"]);
    expect(
      mailInternalHosts({
        databaseUrl: "postgresql://ekklesia@[fd00::5]:5432/ekklesia?host=/run/postgresql,db2",
        storageEndpoint: undefined,
      }),
    ).toEqual(["fd00::5", "/run/postgresql", "db2"]);
    expect(mailInternalHosts({ databaseUrl: "not a url", storageEndpoint: "also not" })).toEqual(
      [],
    );
  });
});
