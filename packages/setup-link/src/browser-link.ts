import { isReady, isReplaced, type Kept, readWelcome, type Welcome } from "./conversation.js";
import { type PairingSecretKind, readPairingAnswer, startPairing } from "./pairing.js";
import { openSecureChannel, type SecureChannel, SecureChannelError } from "./secure-channel.js";

/**
 * Why a browser could not pair:
 *
 * - `mismatch`: the two sides don't know the same secret. The code was mistyped, or this is not the
 *   server it was printed on. Nothing was sent that could tell the other side the code.
 * - `busy`: another browser is trying the code at this moment.
 * - `ended`: the code was used, tried too often, or is too old; or the setup it belonged to is over.
 * - `lost`: the connection ended, or the other side said something no setup server says.
 */
export type PairingFailure = "busy" | "ended" | "lost" | "mismatch";

export class PairingError extends Error {
  readonly reason: PairingFailure;

  constructor(reason: PairingFailure) {
    super(`Pairing failed: ${reason}.`);
    this.name = "PairingError";
    this.reason = reason;
  }
}

/** An open connection to something at the server's address. It is not trusted yet. */
export interface PairingTransport {
  sendText(text: string): void;
  sendPiece(piece: Uint8Array<ArrayBuffer>): void;
  close(): void;
}

/** A connection to the server that printed the code. */
export interface ServerLink {
  readonly welcome: Welcome;
  /**
   * Tells the server that this browser kept its return key, and resolves when the server has used up
   * the code for it. Rejects when the connection ends first: the code then still works.
   */
  kept(): Promise<void>;
  /** Resolves when the connection has ended: lost, or `replaced` by this browser's own newer one. */
  readonly over: Promise<"lost" | "replaced">;
  close(): void;
}

/** The browser's end of a connection: hand it what arrives, and it pairs. */
export interface PairingConversation {
  readonly paired: Promise<ServerLink>;
  text(text: string): void;
  piece(piece: Uint8Array): void;
  /** The transport ended. */
  ended(): void;
}

/** Pairs over an open transport. The secret itself is never sent. */
export function pairOver(
  transport: PairingTransport,
  kind: PairingSecretKind,
  secret: string,
): PairingConversation {
  let resolve!: (link: ServerLink) => void;
  let reject!: (error: PairingError) => void;
  const paired = new Promise<ServerLink>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  let finishOver!: (how: "lost" | "replaced") => void;
  const over = new Promise<"lost" | "replaced">((yes) => {
    finishOver = yes;
  });
  let ready!: () => void;
  let notReady!: (error: PairingError) => void;
  const isUsed = new Promise<void>((yes, no) => {
    ready = yes;
    notReady = no;
  });
  // Nobody waits for it when pairing itself failed.
  isUsed.catch(() => undefined);
  let done = false;
  let channel: SecureChannel | undefined;
  let answered = false;

  const end = (reason: PairingFailure, how: "lost" | "replaced" = "lost"): void => {
    if (!done) {
      done = true;
      reject(new PairingError(reason));
      notReady(new PairingError(reason));
      finishOver(how);
      transport.close();
    }
  };

  const pairing = startPairing(kind, secret);
  let work = pairing.then(({ start }) => transport.sendText(JSON.stringify(start)));
  work.catch(() => end("lost"));

  function welcomed(message: unknown): void {
    const welcome = readWelcome(message);
    // A browser that paired with the code needs its return key, and no other one is given any.
    if (!welcome || (welcome.returnKey !== undefined) !== (kind === "code") || !channel) {
      throw new SecureChannelError();
    }
    const open = channel;
    resolve({
      close: () => end("lost"),
      kept: async () => {
        await open.send({ kind: "kept" } satisfies Kept);
        await isUsed;
      },
      over,
      welcome,
    });
  }

  async function answer(text: string): Promise<void> {
    const message = readPairingAnswer(text);
    if (!message) {
      end("lost");
      return;
    }
    if ("refused" in message) {
      end(message.refused);
      return;
    }
    const finished = (await pairing).finish(message.answer);
    if (!finished) {
      end("mismatch");
      return;
    }
    let first = true;
    channel = await openSecureChannel(finished.sessionKey, "browser", {
      failed: () => end("lost"),
      receive: (received) => {
        if (first) {
          first = false;
          welcomed(received);
        } else if (isReady(received)) {
          ready();
        } else if (isReplaced(received)) {
          end("lost", "replaced");
        }
      },
      send: (piece) => transport.sendPiece(piece),
    });
    if (!done) {
      transport.sendText(JSON.stringify(finished.message));
    }
  }

  return {
    ended: () => end("lost"),
    paired,
    piece: (piece) => (channel ? channel.take(piece) : end("lost")),
    text: (text) => {
      if (answered || done) {
        end("lost");
        return;
      }
      answered = true;
      work = work.then(() => answer(text));
      work.catch(() => end("lost"));
    },
  };
}
