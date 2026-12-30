import { MAX_TRANSPORT_MESSAGE } from "./transport.js";

/**
 * Everything the two sides say after pairing, encrypted with keys only they have (ADR 0135 §4). The
 * transport beneath proves nothing (`transport.ts`), so this is what keeps a password secret.
 *
 * - **Keys:** two AES-256-GCM keys, one for each direction, from the session key with HKDF-SHA-256.
 *   A session key is used for one connection only.
 * - **Nonces:** a counter for each direction. A message that was dropped, repeated, reordered or
 *   changed does not decrypt, and the connection ends.
 * - **Messages** are JSON. Each is encrypted whole and sent in as many pieces as it needs; a piece's
 *   first byte says whether more follow.
 */
export const MAX_MESSAGE = 1_048_576;
const PIECE = MAX_TRANSPORT_MESSAGE - 1;
const TAG = 16;
const LAST = 0;
const MORE = 1;

export type SecureChannelSide = "browser" | "server";

/** The other side sent something that is not the next message. Nothing more is read or sent. */
export class SecureChannelError extends Error {
  constructor() {
    super("The encrypted connection was disturbed.");
    this.name = "SecureChannelError";
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function decodeBase64Url(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) =>
    c.charCodeAt(0),
  );
}

type DirectionKey = Awaited<ReturnType<typeof crypto.subtle.deriveKey>>;

async function directionKey(
  sessionKey: string,
  receiver: SecureChannelSide,
  use: "decrypt" | "encrypt",
): Promise<DirectionKey> {
  const root = await crypto.subtle.importKey("raw", decodeBase64Url(sessionKey), "HKDF", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    {
      hash: "SHA-256",
      info: encoder.encode(`ekklesia setup 1, to the ${receiver}`),
      name: "HKDF",
      salt: new Uint8Array(),
    },
    root,
    { length: 256, name: "AES-GCM" },
    false,
    [use],
  );
}

function nonce(count: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(12);
  new DataView(bytes.buffer).setBigUint64(4, BigInt(count));
  return bytes;
}

export interface SecureChannelWire {
  /** Sends one piece. The transport keeps the order and loses nothing. */
  send(piece: Uint8Array<ArrayBuffer>): void;
  /** Called with each whole message, in order; the next waits until it is done. */
  receive(message: unknown): Promise<void> | void;
  /** Called once, when this channel can't go on: the connection has to be closed. */
  failed(error: unknown): void;
}

export interface SecureChannel {
  /** Encrypts and sends one message. Resolves once it is handed to the transport. */
  send(message: unknown): Promise<void>;
  /** Takes the next piece from the transport. */
  take(piece: Uint8Array): void;
}

export async function openSecureChannel(
  sessionKey: string,
  side: SecureChannelSide,
  wire: SecureChannelWire,
): Promise<SecureChannel> {
  const other: SecureChannelSide = side === "browser" ? "server" : "browser";
  const [sealing, opening] = await Promise.all([
    directionKey(sessionKey, other, "encrypt"),
    directionKey(sessionKey, side, "decrypt"),
  ]);
  let sent = 0;
  let received = 0;
  let over = false;
  let pieces: Uint8Array[] = [];
  let size = 0;
  let outgoing: Promise<void> = Promise.resolve();
  let incoming: Promise<void> = Promise.resolve();

  const fail = (error: unknown): void => {
    if (!over) {
      over = true;
      pieces = [];
      wire.failed(error);
    }
  };

  async function sendNow(text: Uint8Array<ArrayBuffer>): Promise<void> {
    if (over) {
      throw new SecureChannelError();
    }
    const sealed = new Uint8Array(
      await crypto.subtle.encrypt({ iv: nonce(sent), name: "AES-GCM" }, sealing, text),
    );
    sent += 1;
    for (let start = 0; start < sealed.length; start += PIECE) {
      const part = sealed.subarray(start, start + PIECE);
      const piece = new Uint8Array(part.length + 1);
      piece[0] = start + PIECE < sealed.length ? MORE : LAST;
      piece.set(part, 1);
      wire.send(piece);
    }
  }

  async function openNow(sealed: Uint8Array<ArrayBuffer>): Promise<void> {
    if (over) {
      return;
    }
    let message: unknown;
    try {
      const text = await crypto.subtle.decrypt(
        { iv: nonce(received), name: "AES-GCM" },
        opening,
        sealed,
      );
      received += 1;
      message = JSON.parse(decoder.decode(text));
    } catch {
      throw new SecureChannelError();
    }
    await wire.receive(message);
  }

  return {
    send(message) {
      const text = encoder.encode(JSON.stringify(message));
      if (text.length > MAX_MESSAGE) {
        return Promise.reject(
          new RangeError("A setup message is longer than the other side takes."),
        );
      }
      const done = outgoing.then(() => sendNow(text));
      outgoing = done.catch(fail);
      return done;
    },
    take(piece) {
      if (over) {
        return;
      }
      const kind = piece[0];
      size += piece.length - 1;
      const whole = kind === LAST || (kind === MORE && piece.length === MAX_TRANSPORT_MESSAGE);
      if (!whole || piece.length > MAX_TRANSPORT_MESSAGE || size > MAX_MESSAGE + TAG) {
        fail(new SecureChannelError());
        return;
      }
      // Copied: a transport may use its buffer again.
      pieces.push(new Uint8Array(piece.subarray(1)));
      if (kind === MORE) {
        return;
      }
      const sealed = new Uint8Array(size);
      let at = 0;
      for (const part of pieces) {
        sealed.set(part, at);
        at += part.length;
      }
      pieces = [];
      size = 0;
      incoming = incoming.then(() => openNow(sealed)).catch(fail);
    },
  };
}
