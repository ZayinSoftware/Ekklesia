import { describeSetupServer, isReturnKey, type SetupServer } from "@ekklesia/setup-link";

/**
 * The key a paired browser comes back with, kept in this browser only, for the one server that gave it
 * (ADR 0135 §4). It opens nothing once that server's setup is over. A browser that keeps nothing for
 * sites can still set a server up; it only can't come back after it was closed.
 */
const PREFIX = "setup-return-key:";

export interface ReturnKeys {
  read(server: SetupServer): string | undefined;
  /** Whether it was kept. */
  keep(server: SetupServer, returnKey: string): boolean;
  forget(server: SetupServer): void;
}

const name = (server: SetupServer): string => `${PREFIX}${describeSetupServer(server)}`;

export function createReturnKeys(storage: () => Storage): ReturnKeys {
  // Even reading `localStorage` can throw where a browser keeps nothing for sites.
  const attempt = <T>(action: (store: Storage) => T): T | undefined => {
    try {
      return action(storage());
    } catch {
      return undefined;
    }
  };
  return {
    forget: (server) => {
      attempt((store) => store.removeItem(name(server)));
    },
    keep: (server, returnKey) =>
      attempt((store) => {
        store.setItem(name(server), returnKey);
        return store.getItem(name(server)) === returnKey;
      }) === true,
    read: (server) => {
      const kept = attempt((store) => store.getItem(name(server)));
      return isReturnKey(kept) ? kept : undefined;
    },
  };
}
