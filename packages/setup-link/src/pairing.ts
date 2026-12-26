import { client, ready, server } from "@serenity-kit/opaque";

/**
 * Pairing: how a browser and a server that have never met each prove that they know one secret,
 * without sending it (ADR 0135 §4). It is OPAQUE (RFC 9807), from a library; this file only decides
 * what goes into it. The secret is the pairing code the first time, and after that the return key the
 * server gave that browser.
 *
 * Whoever does not know the secret learns nothing that could be tested against it later: each guess
 * takes one exchange with the other side, and the server counts them.
 *
 * **These three messages are frozen.** The setup page published from `main` pairs with the servers of
 * every release that is still supported, before either side knows the other's version.
 */
export type PairingSecretKind = "code" | "return";

/** The browser's first message. */
export interface PairingStart {
  readonly v: 1;
  /** Which secret it knows. */
  readonly with: PairingSecretKind;
  readonly start: string;
}

/**
 * The server's answer, or its refusal: `ended` when the secret can't be used any more, whatever the
 * reason, and `busy` while another browser's try is still running.
 */
export type PairingAnswer = { readonly answer: string } | { readonly refused: PairingRefusal };
export type PairingRefusal = "busy" | "ended";

/** The browser's second message. It is only sent once the server has proved that it knows the secret. */
export interface PairingFinish {
  readonly finish: string;
}

/** The longest handshake message either side reads. Each real one is well under a kilobyte. */
export const MAX_HANDSHAKE_MESSAGE = 4096;

const IDENTIFIERS = { client: "ekklesia-setup-browser", server: "ekklesia-setup-server" } as const;
/**
 * Argon2id with 64 MiB and three passes: about half a second on a phone. It slows guessing for someone
 * who has a server's own record of the code, which only root there can read.
 */
const KEY_STRETCHING = "memory-constrained" as const;

/** What a server keeps of a secret: enough to check it, and not the secret. */
export interface PairingRecord {
  readonly kind: PairingSecretKind;
  readonly serverSetup: string;
  readonly registrationRecord: string;
}

/** Makes a server's record of a secret. */
export async function createPairingRecord(
  kind: PairingSecretKind,
  secret: string,
): Promise<PairingRecord> {
  await ready;
  const serverSetup = server.createSetup();
  const { clientRegistrationState, registrationRequest } = client.startRegistration({
    password: secret,
  });
  const { registrationResponse } = server.createRegistrationResponse({
    registrationRequest,
    serverSetup,
    userIdentifier: kind,
  });
  const { registrationRecord } = client.finishRegistration({
    clientRegistrationState,
    identifiers: IDENTIFIERS,
    keyStretching: KEY_STRETCHING,
    password: secret,
    registrationResponse,
  });
  return { kind, registrationRecord, serverSetup };
}

/** The paired browser's way back, as the server keeps it over a restart: a record of its return key. */
export interface WayBack {
  readonly registration: string;
  readonly setup: string;
}

export const wayBackOf = ({ registrationRecord, serverSetup }: PairingRecord): WayBack => ({
  registration: registrationRecord,
  setup: serverSetup,
});
export const recordOf = ({ registration, setup }: WayBack): PairingRecord => ({
  kind: "return",
  registrationRecord: registration,
  serverSetup: setup,
});

/** The server's half of one exchange. `finish` throws unless the browser proved that it knows the secret. */
export interface ServerPairing {
  readonly answer: PairingAnswer;
  finish(message: PairingFinish): string;
}

/** Answers a browser's first message. Throws when it is not one. */
export async function answerPairing(
  record: PairingRecord,
  message: PairingStart,
): Promise<ServerPairing> {
  await ready;
  const { loginResponse, serverLoginState } = server.startLogin({
    identifiers: IDENTIFIERS,
    registrationRecord: record.registrationRecord,
    serverSetup: record.serverSetup,
    startLoginRequest: message.start,
    userIdentifier: record.kind,
  });
  return {
    answer: { answer: loginResponse },
    finish: ({ finish }) =>
      server.finishLogin({ finishLoginRequest: finish, identifiers: IDENTIFIERS, serverLoginState })
        .sessionKey,
  };
}

/** The browser's half of one exchange. */
export interface BrowserPairing {
  readonly start: PairingStart;
  /**
   * Reads the server's answer: the browser's second message and the session key, or `undefined` when
   * the two sides do not know the same secret. The browser then sends nothing more.
   */
  finish(answer: string): { message: PairingFinish; sessionKey: string } | undefined;
}

export async function startPairing(
  kind: PairingSecretKind,
  secret: string,
): Promise<BrowserPairing> {
  await ready;
  const { clientLoginState, startLoginRequest } = client.startLogin({ password: secret });
  return {
    finish: (answer) => {
      const finished = client.finishLogin({
        clientLoginState,
        identifiers: IDENTIFIERS,
        keyStretching: KEY_STRETCHING,
        loginResponse: answer,
        password: secret,
      });
      return finished
        ? { message: { finish: finished.finishLoginRequest }, sessionKey: finished.sessionKey }
        : undefined;
    },
    start: { start: startLoginRequest, v: 1, with: kind },
  };
}

/** A string of the library's own alphabet, base64url without padding. */
const isWireText = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{1,2048}$/.test(value);

function readFields(text: string): Record<string, unknown> | undefined {
  if (text.length > MAX_HANDSHAKE_MESSAGE) {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Reads a way back, with nothing beside it. */
export function readWayBack(value: unknown): WayBack | undefined {
  const { registration, setup, ...others } = (
    typeof value === "object" && value !== null ? value : {}
  ) as Record<string, unknown>;
  return isWireText(registration) && isWireText(setup) && Object.keys(others).length === 0
    ? { registration, setup }
    : undefined;
}

/** Reads a browser's first message, from anyone. */
export function readPairingStart(text: string): PairingStart | undefined {
  const fields = readFields(text);
  const kind = fields?.with;
  return fields?.v === 1 && (kind === "code" || kind === "return") && isWireText(fields.start)
    ? { start: fields.start, v: 1, with: kind }
    : undefined;
}

/** Reads a server's answer, from anyone. */
export function readPairingAnswer(text: string): PairingAnswer | undefined {
  const fields = readFields(text);
  if (fields?.refused === "busy" || fields?.refused === "ended") {
    return { refused: fields.refused };
  }
  return isWireText(fields?.answer) ? { answer: fields.answer } : undefined;
}

/** Reads a browser's second message, from anyone. */
export function readPairingFinish(text: string): PairingFinish | undefined {
  const fields = readFields(text);
  return isWireText(fields?.finish) ? { finish: fields.finish } : undefined;
}

/** A return key: 256 random bits, for the one browser that paired (ADR 0135 §4). */
export function createReturnKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

/** Whether a value has a return key's form. */
export const isReturnKey = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
