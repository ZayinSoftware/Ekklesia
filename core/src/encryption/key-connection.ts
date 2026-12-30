import type { EncryptionQueryable } from "./store.js";

/** A connection of its own, never one from the process's pool, already connected. */
export interface EncryptionKeyClient extends EncryptionQueryable {
  end(): Promise<void>;
}

export type ConnectEncryptionKeys = () => Promise<EncryptionKeyClient>;

export interface KeyConnection {
  /** Runs `work` on the connection when its turn comes, and rejects with whatever it threw. `work`
   * must not call `run` again: it would wait for itself. */
  run<T>(work: (db: EncryptionQueryable) => Promise<T>): Promise<T>;
}

interface WaitingWork {
  readonly attempt: (db: EncryptionQueryable) => Promise<void>;
  readonly reject: (error: unknown) => void;
}

/**
 * Where a process does its key work in the database (ADR 0081 §2): one connection of its own, opened
 * when there is work, given to one piece of work at a time, and closed when none is waiting.
 *
 * Never the process's one pool (ADR 0016). A caller may seal a value inside a transaction, which
 * holds a pooled connection; key work waiting for a second one, in enough callers at once, would have
 * them all wait for each other. And never the caller's transaction, whose rollback would return uses
 * already spent. Key work is rare, because keys and reserved uses are kept in memory, and whether
 * somebody was deleted is asked for many values at once. So one connection is enough, as for a snapshot
 * reader's claim (ADR 0085).
 */
export function createKeyConnection(connect: ConnectEncryptionKeys): KeyConnection {
  const waiting: WaitingWork[] = [];
  let working = false;

  const workThrough = async (): Promise<void> => {
    let client: EncryptionKeyClient | undefined;
    for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
      try {
        client ??= await connect();
      } catch (error) {
        // Whoever waits meanwhile would only wait for the same failure again.
        for (const { reject } of [next, ...waiting.splice(0)]) reject(error);
        break;
      }
      try {
        await next.attempt(client);
      } catch (error) {
        // The connection may be what failed: the next piece of work gets a new one.
        next.reject(error);
        await client.end().catch(() => undefined);
        client = undefined;
      }
    }
    working = false;
    await client?.end().catch(() => undefined);
  };

  return Object.freeze({
    run: <T>(work: (db: EncryptionQueryable) => Promise<T>) =>
      new Promise<T>((resolve, reject) => {
        waiting.push({ attempt: async (db) => resolve(await work(db)), reject });
        if (!working) {
          working = true;
          void workThrough();
        }
      }),
  });
}
