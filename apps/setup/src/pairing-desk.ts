import {
  answerPairing,
  createPairingRecord,
  createReturnKey,
  type PairingAnswer,
  type PairingFinish,
  type PairingRecord,
  type PairingRefusal,
  type PairingStart,
  recordOf,
  type WayBack,
  wayBackOf,
} from "@ekklesia/setup-link";

export const CODE_LIFETIME_MS = 60 * 60 * 1000;
export const CODE_TRIES = 5;

/** One browser's exchange, once the server has answered its first message. */
export interface PairingTry {
  readonly answer: PairingAnswer;
  /** Whether this browser came with the pairing code, and so needs a return key. */
  readonly withCode: boolean;
  /** The session key. Throws unless the browser proved that it knows the secret. */
  finish(message: PairingFinish): string;
  /** Ends a try that did not finish. Does nothing after `finish`. */
  abandon(): void;
}

/** A return key for the browser that paired, which starts to work when that browser has kept it. */
export interface ReturnKeyOffer {
  readonly returnKey: string;
  /** What the server keeps of it, so that the browser can come back after a restart as well. */
  readonly wayBack: WayBack;
  /** Uses up the pairing code. `false` when another browser was first. */
  keep(): boolean;
}

export interface PairingDeskOptions {
  readonly back?: WayBack | undefined;
  readonly code?: string | undefined;
  readonly lifetimeMs?: number;
  readonly now?: () => number;
  readonly tries?: number;
}

/**
 * Who may pair, and how often (ADR 0135 §4). The code works for 60 minutes, for five wrong tries and
 * for one browser:
 *
 * - A try counts when it **starts**, so closing the connection early gains nothing, and is given back
 *   only when it succeeds.
 * - Tries with the code run one at a time.
 * - The code is used up when the browser that paired has kept its return key, not before: a browser
 *   that lost the network in between can use the code again.
 *
 * The code is in this process's memory alone: when it ends, the code works nowhere, and running the
 * setup line again makes a new one. The way back of the browser that paired is kept by the installer.
 */
export class PairingDesk {
  readonly #lifetimeMs: number;
  readonly #now: () => number;
  readonly #openedAt: number;
  #code: PairingRecord | undefined;
  #returning: PairingRecord | undefined;
  #triesLeft: number;
  #trying = false;

  private constructor(code: PairingRecord | undefined, options: PairingDeskOptions) {
    this.#code = code;
    this.#returning = options.back && recordOf(options.back);
    this.#lifetimeMs = options.lifetimeMs ?? CODE_LIFETIME_MS;
    this.#now = options.now ?? (() => performance.now());
    this.#openedAt = this.#now();
    this.#triesLeft = options.tries ?? CODE_TRIES;
  }

  static async open(options: PairingDeskOptions): Promise<PairingDesk> {
    const { code } = options;
    return new PairingDesk(code ? await createPairingRecord("code", code) : undefined, options);
  }

  /** Whether the code can still pair a browser. */
  get codeWorks(): boolean {
    return (
      this.#code !== undefined &&
      this.#triesLeft > 0 &&
      this.#now() - this.#openedAt < this.#lifetimeMs
    );
  }

  async start(message: PairingStart): Promise<PairingTry | PairingRefusal> {
    if (message.with === "return") {
      // 256 random bits: guessing is hopeless, so nothing is counted, and nobody on the network can
      // lock the paired browser out by guessing.
      if (!this.#returning) {
        return "ended";
      }
      const pairing = await answerPairing(this.#returning, message);
      return {
        abandon: () => undefined,
        answer: pairing.answer,
        finish: pairing.finish,
        withCode: false,
      };
    }
    // Checked, counted and marked before anything is awaited, so two messages can't share one try.
    if (!this.#code || !this.codeWorks) {
      return "ended";
    }
    if (this.#trying) {
      return "busy";
    }
    this.#trying = true;
    this.#triesLeft -= 1;
    let open = true;
    const end = (): void => {
      if (open) {
        open = false;
        this.#trying = false;
      }
    };
    try {
      const pairing = await answerPairing(this.#code, message);
      return {
        abandon: end,
        answer: pairing.answer,
        finish: (second) => {
          if (!open) {
            throw new Error("This try is over.");
          }
          try {
            const sessionKey = pairing.finish(second);
            this.#triesLeft += 1;
            return sessionKey;
          } finally {
            end();
          }
        },
        withCode: true,
      };
    } catch (error) {
      end();
      throw error;
    }
  }

  async offerReturnKey(): Promise<ReturnKeyOffer> {
    const returnKey = createReturnKey();
    const record = await createPairingRecord("return", returnKey);
    return {
      keep: () => {
        if (!this.#code) {
          return false;
        }
        this.#code = undefined;
        this.#returning = record;
        return true;
      },
      returnKey,
      wayBack: wayBackOf(record),
    };
  }
}
