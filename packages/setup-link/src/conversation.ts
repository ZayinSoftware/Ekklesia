import { isReturnKey } from "./pairing.js";

/**
 * The messages about the connection itself, on the encrypted channel. The server says which page it
 * needs, because the page the link opens is `main`'s and a server can be of any supported release, and
 * gives the browser the key it can come back with. The browser says that it kept it, and only then is
 * the pairing code used up (ADR 0135 §4).
 *
 * Like the pairing messages, **these are frozen**: `main`'s page reads every supported server's.
 */
export interface Welcome {
  readonly kind: "welcome";
  /** The page made for this server: `main`, or a release's version. */
  readonly page: string;
  /** Only after pairing with the code. */
  readonly returnKey?: string;
}
export interface Kept {
  readonly kind: "kept";
}

/** The server's answer to `kept`: this browser is the one doing the setup, and can always come back. */
export interface Ready {
  readonly kind: "ready";
}

/** The server's last message to a browser whose setup went on in another tab or window of it. */
export interface Replaced {
  readonly kind: "replaced";
}

/** Whether a value names a page this repository publishes. It becomes part of an address. */
export const isSetupPage = (value: unknown): value is string =>
  typeof value === "string" && /^(?:main|\d{1,4}\.\d{1,4}\.\d{1,4})$/.test(value);

const fields = (message: unknown): Record<string, unknown> =>
  typeof message === "object" && message !== null ? (message as Record<string, unknown>) : {};

export function readWelcome(message: unknown): Welcome | undefined {
  const { kind, page, returnKey } = fields(message);
  if (kind !== "welcome" || !isSetupPage(page)) {
    return undefined;
  }
  if (returnKey === undefined) {
    return { kind, page };
  }
  return isReturnKey(returnKey) ? { kind, page, returnKey } : undefined;
}

export const isReady = (message: unknown): message is Ready => fields(message).kind === "ready";

export const isReplaced = (message: unknown): message is Replaced =>
  fields(message).kind === "replaced";

export const isKept = (message: unknown): message is Kept => fields(message).kind === "kept";
