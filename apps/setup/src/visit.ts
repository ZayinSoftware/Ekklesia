import { setTimeout as pause } from "node:timers/promises";
import {
  type Answered,
  isKept,
  MAX_HANDSHAKE_MESSAGE,
  openSecureChannel,
  type Ready,
  type Replaced,
  readAsked,
  readPairingFinish,
  readPairingStart,
  type SecureChannel,
  type StateChanged,
  type WayBack,
  type Welcome,
} from "@ekklesia/setup-link";
import type { SetupDoor } from "./door.js";
import type { PairingDesk, PairingTry, ReturnKeyOffer } from "./pairing-desk.js";

/** How long a browser has from its first packet until it is paired. */
export const PAIRING_TIMEOUT_MS = 15_000;
/** How long a replaced connection has to hear that it was. */
const REPLACED_MS = 1000;
/** How often the installer is asked to keep a browser that paired, and how long it is given in between. */
const REMEMBER_TRIES = 5;
const REMEMBER_PAUSE_MS = 500;

/** One browser's connection, as this process sees it. */
export interface VisitWire {
  sendText(text: string): void;
  sendPiece(piece: Uint8Array): void;
  close(): void;
}

export interface VisitOptions {
  readonly desk: PairingDesk;
  readonly door: SetupDoor;
  /** The page this server needs. */
  readonly page: string;
  readonly wire: VisitWire;
  /** Called once, when this browser is the one doing the setup. */
  readonly paired: (visit: Visit) => void;
  readonly timeoutMs?: number;
}

/**
 * One browser's connection, from its first message to its last. Until it has paired, its peer is
 * anyone on the network: two short text messages are read, nothing about the server is said, and
 * anything unexpected ends it without a word.
 */
export class Visit {
  readonly #options: VisitOptions;
  readonly #deadline: NodeJS.Timeout;
  #work: Promise<void> = Promise.resolve();
  #try: PairingTry | undefined;
  #offer: ReturnKeyOffer | undefined;
  #channel: SecureChannel | undefined;
  #texts = 0;
  #paired = false;
  #remembered: Promise<void> = Promise.resolve();
  #unwatch: (() => void) | undefined;
  #closed = false;

  constructor(options: VisitOptions) {
    this.#options = options;
    this.#deadline = setTimeout(() => this.close(), options.timeoutMs ?? PAIRING_TIMEOUT_MS);
  }

  get paired(): boolean {
    return this.#paired;
  }

  /** A text message: only the two of the pairing exchange. */
  text(text: string): void {
    this.#texts += 1;
    if (this.#closed || this.#texts > 2 || text.length > MAX_HANDSHAKE_MESSAGE) {
      this.close();
      return;
    }
    const step = this.#texts === 1 ? () => this.#start(text) : () => this.#finish(text);
    this.#work = this.#work.then(step).catch(() => this.close());
  }

  /** A piece of an encrypted message. */
  piece(piece: Uint8Array): void {
    if (!this.#channel) {
      this.close();
      return;
    }
    this.#channel.take(piece);
  }

  /** This browser went on in another connection. It is told, so that it does not come back by itself. */
  replace(): void {
    const last: Replaced = { kind: "replaced" };
    this.#channel?.send(last).catch(() => undefined);
    // Closing at once could overtake the message.
    setTimeout(() => this.close(), REPLACED_MS).unref();
  }

  /** Ends the connection from this side, or tidies up after the other side did. */
  close(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    clearTimeout(this.#deadline);
    this.#unwatch?.();
    this.#try?.abandon();
    this.#options.wire.close();
  }

  async #start(text: string): Promise<void> {
    const message = readPairingStart(text);
    if (!message || this.#closed) {
      this.close();
      return;
    }
    const started = await this.#options.desk.start(message);
    if (typeof started === "string") {
      this.#sendText({ refused: started });
      return;
    }
    if (this.#closed) {
      started.abandon();
      return;
    }
    this.#try = started;
    this.#sendText(started.answer);
  }

  async #finish(text: string): Promise<void> {
    const message = readPairingFinish(text);
    const current = this.#try;
    if (!message || !current || this.#closed) {
      this.close();
      return;
    }
    const sessionKey = current.finish(message);
    const { desk, page, wire } = this.#options;
    const channel = await openSecureChannel(sessionKey, "server", {
      failed: () => this.close(),
      receive: (received) => this.#receive(received),
      send: (piece) => wire.sendPiece(piece),
    });
    const offer = current.withCode ? await desk.offerReturnKey() : undefined;
    if (this.#closed) {
      return;
    }
    this.#channel = channel;
    this.#offer = offer;
    const welcome: Welcome = {
      kind: "welcome",
      page,
      ...(offer ? { returnKey: offer.returnKey } : {}),
    };
    await channel.send(welcome);
  }

  async #receive(message: unknown): Promise<void> {
    if (this.#paired) {
      await this.#asked(message);
      return;
    }
    if (!isKept(message) || (this.#offer && !this.#offer.keep())) {
      this.close();
      return;
    }
    clearTimeout(this.#deadline);
    this.#paired = true;
    this.#options.paired(this);
    if (this.#offer) {
      this.#remembered = this.#remember(this.#offer.wayBack);
    }
    await this.#channel?.send({ kind: "ready" } satisfies Ready);
    this.#unwatch = this.#options.door.watch((state) => this.#say({ kind: "state", state }));
    if (this.#closed) {
      this.#unwatch();
    }
  }

  /**
   * Has the installer keep this browser's way back. Without it, a restart of the server would leave the
   * setup behind for good, so nothing the browser asks for goes before it: the installer does one thing
   * at a time, and turns away what has waited too long.
   */
  async #remember(wayBack: WayBack): Promise<void> {
    for (let tries = 1; tries <= REMEMBER_TRIES; tries += 1) {
      const { ok } = await this.#options.door.ask({ ask: "paired", ...wayBack });
      if (ok) {
        return;
      }
      await pause(REMEMBER_PAUSE_MS, undefined, { ref: false });
    }
  }

  /** A paired browser's request. The next one waits until this one is answered. */
  async #asked(message: unknown): Promise<void> {
    const asked = readAsked(message);
    if (!asked) {
      // Only something that is not the page asks for what does not exist.
      this.close();
      return;
    }
    await this.#remembered;
    const answer = await this.#options.door.ask(asked.request);
    this.#say({ answer, id: asked.id, kind: "answer" });
  }

  #say(message: Answered | StateChanged): void {
    if (!this.#closed) {
      // A connection that ended meanwhile: the browser hears it again when it is back.
      this.#channel?.send(message).catch(() => undefined);
    }
  }

  #sendText(message: object): void {
    if (!this.#closed) {
      this.#options.wire.sendText(JSON.stringify(message));
    }
  }
}
