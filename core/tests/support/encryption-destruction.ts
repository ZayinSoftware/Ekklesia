import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { expect } from "vitest";
import { diagnoseEncryption } from "../../src/encryption/diagnosis.js";
import {
  coreEncryptionDomain,
  type DestructionTarget,
  type EncryptionDomain,
  type EncryptionService,
  type EncryptionSubject,
  type KeyScope,
  moduleEncryptionDomain,
} from "../../src/encryption/index.js";
import { createLedgerFile, LEDGER_FILE } from "../../src/encryption/ledger-file.js";
import { parseLedger } from "../../src/encryption/ledger-format.js";
import { openLedgerSeals } from "../../src/encryption/ledger-key.js";
import { createLocalKeyProvider } from "../../src/encryption/local-provider.js";
import { inKeyTransaction } from "../../src/encryption/store.js";
import {
  auditRecords,
  type Installation,
  keyRef,
  opened,
  query,
  refusal,
  type ServiceChoices,
} from "./encryption-installation.js";

/** What the suites about destroying keys and the destroyed-key ledger share. */

const here = path.dirname(fileURLToPath(import.meta.url));

export const contact = moduleEncryptionDomain("people", "person.contact", "personal");
export const notes = coreEncryptionDomain("audit.notes", "sensitive");
export const person = (id: string): EncryptionSubject => ({ id, type: "person" });
export const personal = (id: string): KeyScope => ({ kind: "subject", subject: person(id) });

export interface Kept {
  readonly domain: EncryptionDomain;
  readonly field: string;
  readonly recordId: string;
  readonly envelope: string;
}

export async function keep(
  site: Installation,
  recordId: string,
  scope?: KeyScope,
  domain = contact,
): Promise<Kept> {
  const place = { domain, field: "text", recordId };
  const envelope = await site
    .service()
    .seal({ ...place, value: `text of ${recordId}`, ...(scope === undefined ? {} : { scope }) });
  return { ...place, envelope };
}

/** What a process that starts now reads. */
export const reads = (site: Installation, value: Kept) => opened(site.service().open(value));

/** Deletes something in a transaction of its own that asks for its keys to be destroyed. A process that
 * starts for it first finishes what already waits; `by` is one that has been running. */
export async function deletion(
  site: Installation,
  target: DestructionTarget,
  by = site.service(),
): Promise<void> {
  const client = await site.pool.connect();
  try {
    await inKeyTransaction(client, () =>
      by.requestDestruction(client, { deletionId: randomUUID(), domain: contact, target }),
    );
  } finally {
    client.release();
  }
}

export const deletePerson = (site: Installation, id: string, by?: EncryptionService) =>
  deletion(site, { kind: "subject", subject: person(id) }, by);

/** As if every deletion had been completed an hour before. */
export const agesDeletions = (site: Installation) =>
  query(
    site.database.adminUrl,
    "UPDATE ekklesia_core_key_destruction SET completed_at = completed_at - interval '61 minutes'",
  );

/** A process that has been running for a while. */
export async function runningService(site: Installation, choices: ServiceChoices = {}) {
  const service = site.service(choices);
  expect(await service.status()).toEqual({ state: "available" });
  return service;
}

/**
 * Lets a test stop a process at one statement of its key work and do something meanwhile. Give `opened` to
 * the process. `at` stops it the next time it is about to run a statement with this text, or, with
 * `answered`, when the database has answered it and the process does not know yet.
 */
export function stoppable() {
  let next:
    | {
        readonly statement: string;
        readonly answered: boolean;
        readonly reach: () => void;
        readonly released: Promise<void>;
      }
    | undefined;
  return {
    opened(client: Client): void {
      const query = client.query.bind(client) as (...given: unknown[]) => Promise<unknown>;
      const stopping = async (...given: unknown[]) => {
        const stop = next;
        if (stop === undefined || !String(given[0]).includes(stop.statement)) {
          return query(...given);
        }
        next = undefined;
        const answer = stop.answered ? await query(...given) : undefined;
        stop.reach();
        await stop.released;
        return answer ?? query(...given);
      };
      Object.assign(client, { query: stopping });
    },
    at(statement: string, { answered = false } = {}) {
      const reached = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      next = { answered, reach: reached.resolve, released: released.promise, statement };
      return { reached: reached.promise, release: released.resolve };
    },
  };
}

export const sealsOf = (site: Installation) =>
  openLedgerSeals(site.pool, createLocalKeyProvider(site.directory));

export const ledgerFile = (site: Installation) => path.join(site.directory, LEDGER_FILE);

export async function ledgerEntries(site: Installation) {
  const read = await createLedgerFile(site.directory).read();
  if (read.state === "missing") throw new Error("The ledger file is missing.");
  const { entries, state } = parseLedger(read.text, await sealsOf(site));
  if (state !== "verified") throw new Error(`The ledger file is ${state}.`);
  return entries;
}

export const listedKeys = async (site: Installation) =>
  (await ledgerEntries(site)).flatMap((entry) => (entry.kind === "key" ? [entry.keyId] : []));

export const databaseCopy = async (site: Installation) =>
  (
    await query<{ entry: string }>(
      site.database.adminUrl,
      "SELECT entry FROM ekklesia_core_destroyed_key ORDER BY seq",
    )
  ).map(({ entry }) => entry);

/** Every copy of the ledger holds the same entries. */
export async function expectCopiesMatch(site: Installation): Promise<void> {
  expect(await databaseCopy(site)).toEqual((await ledgerEntries(site)).map((entry) => entry.line));
}

export const destroyedInAudit = async (site: Installation) =>
  (await auditRecords(site.database.runtimeUrl))
    .filter(({ action }) => action === "encryption.key.destroy")
    .map(({ metadata }) => metadata);

export const stateOf = async (site: Installation, value: Kept) =>
  (
    await query<{ state: string }>(
      site.database.adminUrl,
      "SELECT state FROM ekklesia_core_key WHERE id = $1",
      [keyRef(value.envelope)],
    )
  )[0]?.state;

export const diagnose = (site: Installation) =>
  diagnoseEncryption(
    site.pool,
    createLocalKeyProvider(site.directory),
    createLedgerFile(site.directory),
  );

/** Runs `pnpm encryption:ledger` as an operator does. */
export const ledgerCommand = (site: Installation, args: readonly string[]) =>
  new Promise<{ code: number | null; output: string }>((resolve) => {
    const spawned = spawn(
      process.execPath,
      [path.join(here, "..", "..", "dist", "cli", "encryption-ledger.js"), ...args],
      {
        env: {
          DATABASE_URL: site.database.runtimeUrl,
          EKKLESIA_ENCRYPTION_KEY_DIR: site.directory,
          NODE_ENV: "development",
          PATH: process.env.PATH ?? "",
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    spawned.stdout.on("data", (chunk) => (output += chunk));
    spawned.stderr.on("data", (chunk) => (output += chunk));
    spawned.on("close", (code) => {
      expect(output).not.toContain(site.directory);
      expect(output).not.toContain(site.database.name);
      resolve({ code, output });
    });
  });

/** Encrypted data is unavailable for `reason`, which is recorded, and `value` is not read. */
export async function expectUnavailable(
  site: Installation,
  value: Kept,
  reason: string,
  record: { readonly action: string; readonly metadata: object },
): Promise<void> {
  const files = await readdir(site.directory);
  const records: unknown[] = [];
  const service = site.service({ records });
  expect(await service.status()).toEqual({ reason, state: "unavailable" });
  // Nothing is read, for anyone, and nothing is written or destroyed.
  expect(await refusal(service.open(value))).toBe(`ENCRYPTION_UNAVAILABLE ${reason}`);
  expect(await refusal(service.seal({ ...value, value: "x" }))).toBe(
    `ENCRYPTION_UNAVAILABLE ${reason}`,
  );
  expect(await refusal(service.completeDestructions())).toBe(`ENCRYPTION_UNAVAILABLE ${reason}`);
  expect(records).toEqual([
    { ...record, actor: { kind: "system" }, outcome: "failed", reasonCode: reason },
  ]);
  // It never makes a new ledger, nor changes the one it finds.
  expect(await readdir(site.directory)).toEqual(files);
}

/** Another process that finishes what waits, by itself. */
export const destroyingProcess = (site: Installation) => {
  const spawned = spawn(
    process.execPath,
    [path.join(here, "encryption-destruction-child.mjs"), site.database.runtimeUrl, site.directory],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  spawned.stdout.on("data", (chunk) => (output += chunk));
  spawned.stderr.on("data", (chunk) => (output += chunk));
  const ended = new Promise<string>((resolve) => spawned.on("close", () => resolve(output)));
  return { ended, kill: () => spawned.kill("SIGKILL") };
};

/** Another process that encrypts for one person until it is refused. */
export const writingProcess = (site: Installation, id: string) => {
  const spawned = spawn(
    process.execPath,
    [path.join(here, "encryption-writing-child.mjs"), site.database.runtimeUrl, site.directory, id],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  const ended = new Promise<{
    readonly accepted: readonly number[];
    readonly envelopes: readonly string[];
    readonly refused: { readonly at: number; readonly code: string };
  }>((resolve, reject) =>
    spawned.on("close", () => {
      const said = output.split("\n")[1] ?? "";
      if (said.startsWith("{")) resolve(JSON.parse(said));
      else reject(new Error(`The writing process said: ${output}`));
    }),
  );
  const warm = new Promise<void>((resolve) =>
    spawned.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.startsWith("warm\n")) resolve();
    }),
  );
  spawned.stderr.on("data", (chunk) => (output += chunk));
  return { ended, warm: Promise.race([warm, ended.then(() => undefined)]) };
};

/** Runs that process until it waits for what `sql` locks, and kills it there. */
export async function killedAt(
  site: Installation,
  sql: string,
  values: unknown[],
  reached: () => Promise<void>,
): Promise<void> {
  const blocker = new Client({ connectionString: site.database.adminUrl });
  await blocker.connect();
  try {
    await blocker.query("BEGIN");
    // A row, or a whole table.
    expect((await blocker.query(sql, values)).rowCount ?? 1).toBe(1);
    const process = destroyingProcess(site);
    // On another connection: one transaction sees the activity of its own start.
    await expect
      .poll(
        () =>
          query(
            site.database.adminUrl,
            "SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
          ),
        { timeout: 20_000 },
      )
      .toHaveLength(1);
    await reached();
    process.kill();
    expect(await process.ended).toBe("");
  } finally {
    await blocker.query("ROLLBACK");
    await blocker.end();
  }
}
