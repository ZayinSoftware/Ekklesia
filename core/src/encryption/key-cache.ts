/**
 * Unwrapped keys in this process's memory (ADR 0081 §4): at most `capacity` of them, the least
 * recently used leaving first, and each for at most `lifetimeMs` after it was opened.
 *
 * **A key leaves on time whether or not anyone asks again**: a timer drops it, so a domain nobody uses
 * any more keeps no key in memory.
 *
 * **Nothing else may keep a key.** Whatever needs one later remembers its name, and asks here again.
 * JavaScript cannot promise that memory is wiped (ADR 0081 §4): what leaves here can be collected.
 */
export interface KeyCache<Entry> {
  /** The entry, unless it left. It then counts as the most recently used. */
  get(name: string): Entry | undefined;
  set(name: string, entry: Entry): void;
  /** Drops every entry that `matches`. */
  deleteWhere(matches: (entry: Entry) => boolean): void;
  readonly size: number;
}

export function createKeyCache<Entry>(options: {
  readonly capacity: number;
  readonly lifetimeMs: number;
  readonly now: () => number;
  /** Told of every entry that leaves, for any reason. */
  readonly onLeave?: (entry: Entry) => void;
}): KeyCache<Entry> {
  const { capacity, lifetimeMs, now, onLeave } = options;
  const held = new Map<string, { readonly entry: Entry; readonly expiresAt: number }>();
  let timer: NodeJS.Timeout | undefined;

  const remove = (name: string): void => {
    const found = held.get(name);
    if (found === undefined) return;
    held.delete(name);
    onLeave?.(found.entry);
  };

  const dropExpired = (): void => {
    timer = undefined;
    for (const [name, { expiresAt }] of [...held]) if (expiresAt <= now()) remove(name);
    schedule();
  };

  /** One timer, for whichever entry is due first. It keeps no process alive. */
  const schedule = (): void => {
    if (timer !== undefined || held.size === 0) return;
    const due = Math.min(...[...held.values()].map(({ expiresAt }) => expiresAt));
    timer = setTimeout(dropExpired, Math.max(1, due - now()));
    timer.unref();
  };

  return Object.freeze({
    deleteWhere(matches: (entry: Entry) => boolean): void {
      for (const [name, { entry }] of [...held]) if (matches(entry)) remove(name);
    },
    get(name: string): Entry | undefined {
      const found = held.get(name);
      if (found === undefined) return undefined;
      if (found.expiresAt <= now()) {
        remove(name);
        return undefined;
      }
      // Put back last: the first one is always the least recently used.
      held.delete(name);
      held.set(name, found);
      return found.entry;
    },
    set(name: string, entry: Entry): void {
      remove(name);
      held.set(name, { entry, expiresAt: now() + lifetimeMs });
      while (held.size > capacity) remove(held.keys().next().value as string);
      schedule();
    },
    get size(): number {
      return held.size;
    },
  });
}
