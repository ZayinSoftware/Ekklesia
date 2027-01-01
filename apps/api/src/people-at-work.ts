/**
 * Who has the Dashboard open, by account, as far as an update of the platform has to know (ADR 0152 §10): each
 * open Dashboard asks for the server's notice about twice a minute (`./server-notice-routes.js`), and whoever
 * asked in the last minutes is at work.
 *
 * Only in this process's memory, and only until then: nobody's hours are kept, counted or shown. All that is ever
 * said of it is how many others there are.
 */

/** A browser asks for a page in the background once a minute at least. */
const AT_WORK_MS = 150_000;

export interface PeopleAtWork {
  /** This account's Dashboard asked just now. */
  seen(accountId: string): void;
  /** How many other accounts have it open. */
  others(accountId: string): number;
}

export function createPeopleAtWork(now: () => number = Date.now): PeopleAtWork {
  /** When each was last seen, the longest ago first. */
  const last = new Map<string, number>();
  const forget = (): void => {
    const since = now() - AT_WORK_MS;
    for (const [accountId, at] of last) {
      if (at > since) {
        return;
      }
      last.delete(accountId);
    }
  };
  return Object.freeze({
    others(accountId: string) {
      forget();
      return last.size - (last.has(accountId) ? 1 : 0);
    },
    seen(accountId: string) {
      forget();
      last.delete(accountId);
      last.set(accountId, now());
    },
  });
}
