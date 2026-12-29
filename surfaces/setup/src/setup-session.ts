import {
  isLocalServer,
  PairingError,
  type PairingSecretKind,
  readSetupLink,
  type ServerLink,
  type SetupAnswer,
  type SetupRequest,
  type SetupServer,
  type SetupState,
} from "@ekklesia/setup-link";
import { type Connect, UnreachableError, UnsupportedBrowserError } from "./connection.js";
import type { ReturnKeys } from "./return-keys.js";

export type SetupView =
  /** The page was opened without a server's link. */
  | { readonly kind: "no-server" }
  /** The link names a server on the internet, which anyone could have sent. */
  | { readonly kind: "confirm"; readonly server: SetupServer }
  | { readonly kind: "code"; readonly server: SetupServer; readonly problem?: "ended" | "mismatch" }
  | { readonly kind: "connecting"; readonly server: SetupServer; readonly again: boolean }
  | {
      readonly kind: "trouble";
      readonly server: SetupServer;
      readonly problem: "busy" | "elsewhere" | "lost" | "storage" | "unreachable" | "unsupported";
    }
  | { readonly kind: "paired"; readonly server: SetupServer; readonly state: SetupState };

export interface SetupSessionOptions {
  readonly connect: Connect;
  readonly returnKeys: ReturnKeys;
  /** The page this is. A server that needs another one gets it from the same place. */
  readonly page: string;
  readonly openPage: (page: string, server: SetupServer) => void;
  /** How long to wait before each new attempt after a connection was lost. */
  readonly retryDelaysMs?: readonly number[];
  readonly wait?: (ms: number) => Promise<void>;
}

/** With what each attempt takes, ten minutes: a server that is restarted is back by then. */
const RETRY_DELAYS_MS = [0, 1000, 3000, 5000, ...Array<number>(20).fill(10_000)];

/**
 * One visit to the setup page: which server, whether to ask for the code, what went wrong, and the
 * working connection. How far setup is, the server says: nothing of it is kept here.
 */
export class SetupSession {
  readonly #options: SetupSessionOptions;
  readonly #listeners = new Set<() => void>();
  #view: SetupView = { kind: "no-server" };
  #attempt: AbortController | undefined;
  #waiting: { server: SetupServer; code?: string } | undefined;
  /** The return key, also where this browser would not keep it. */
  #returnKey: string | undefined;
  #link: ServerLink | undefined;
  #state: SetupState | undefined;
  #left = false;

  constructor(options: SetupSessionOptions) {
    this.#options = options;
  }

  readonly view = (): SetupView => this.#view;

  /**
   * How far setup was when it was last heard, also while the connection is away: what a person is
   * typing stays on its screen until the browser is back.
   */
  readonly state = (): SetupState | undefined => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Starts from a link's fragment: on opening the page, and again when another link is opened in it. */
  open(fragment: string): void {
    this.#attempt?.abort();
    this.#returnKey = undefined;
    this.#state = undefined;
    this.#left = false;
    const link = readSetupLink(fragment);
    if (!link) {
      this.#show({ kind: "no-server" });
      return;
    }
    const { code, ...server } = link;
    this.#waiting = code === undefined ? { server } : { code, server };
    if (isLocalServer(server.address)) {
      this.confirm();
    } else {
      this.#show({ kind: "confirm", server });
    }
  }

  /** The person said that this is their server, or it can only be one on their own network. */
  confirm(): void {
    const waiting = this.#waiting;
    if (!waiting) {
      return;
    }
    const { code, server } = waiting;
    const returnKey = this.#options.returnKeys.read(server) ?? this.#returnKey;
    if (returnKey !== undefined) {
      // A scanned code comes second: the browser that paired is let in by its own key alone.
      this.#returnKey = returnKey;
      void this.#pair(server, "return", returnKey, code);
    } else if (code !== undefined) {
      void this.#pair(server, "code", code);
    } else {
      this.#show({ kind: "code", server });
    }
  }

  /** Tries a code the person typed. */
  enter(code: string): void {
    if (this.#view.kind === "code") {
      void this.#pair(this.#view.server, "code", code);
    }
  }

  /**
   * Asks the installer for something. `undefined` when the connection ended before the answer: the
   * browser comes back by itself, and the state says what became of it.
   */
  readonly ask = async (request: SetupRequest): Promise<SetupAnswer | undefined> =>
    this.#link?.ask(request).catch(() => undefined);

  /**
   * Setup is over. The page stays as it is, and the connection that ends now is not missed. A server
   * that did not hear it can still be told: opening the page again finds the way back.
   */
  readonly leave = (): void => {
    const view = this.#view;
    if (view.kind !== "paired") {
      return;
    }
    this.#left = true;
    void this.ask({ ask: "leave" }).then((answer) => {
      if (answer?.ok) {
        this.#options.returnKeys.forget(view.server);
      }
    });
  };

  /** Tries again after trouble, with what this browser has. */
  retry(): void {
    if (this.#view.kind === "trouble") {
      this.confirm();
    }
  }

  async #pair(
    server: SetupServer,
    kind: PairingSecretKind,
    secret: string,
    code?: string,
  ): Promise<void> {
    const attempt = this.#begin();
    this.#show({ again: false, kind: "connecting", server });
    try {
      const link = await this.#options.connect(server, kind, secret, attempt.signal);
      await this.#welcomed(server, link, attempt);
    } catch (error) {
      if (attempt.signal.aborted) {
        return;
      }
      if (kind === "return" && this.#refused(server, error)) {
        if (code !== undefined) {
          await this.#pair(server, "code", code);
          return;
        }
        this.#show({ kind: "code", server });
        return;
      }
      this.#failed(server, error);
    }
  }

  /** Whether the server doesn't know the return key: another setup on the same address, or one that is over. */
  #refused(server: SetupServer, error: unknown): boolean {
    const refused =
      error instanceof PairingError && (error.reason === "ended" || error.reason === "mismatch");
    if (refused) {
      this.#options.returnKeys.forget(server);
      this.#returnKey = undefined;
    }
    return refused;
  }

  #begin(): AbortController {
    this.#attempt?.abort();
    this.#attempt = new AbortController();
    return this.#attempt;
  }

  #failed(server: SetupServer, error: unknown): void {
    if (
      error instanceof PairingError &&
      (error.reason === "ended" || error.reason === "mismatch")
    ) {
      // The link's own code is the one that failed: from here on the person types it.
      this.#waiting = { server };
      this.#show({ kind: "code", problem: error.reason, server });
      return;
    }
    const problem =
      error instanceof UnsupportedBrowserError
        ? "unsupported"
        : error instanceof UnreachableError
          ? "unreachable"
          : error instanceof PairingError && error.reason === "busy"
            ? "busy"
            : "lost";
    this.#show({ kind: "trouble", problem, server });
  }

  async #welcomed(server: SetupServer, link: ServerLink, attempt: AbortController): Promise<void> {
    if (attempt.signal.aborted) {
      // The person opened another link meanwhile. What this server gave is left unused.
      link.close();
      return;
    }
    const { page, returnKey } = link.welcome;
    const kept = returnKey === undefined || this.#options.returnKeys.keep(server, returnKey);
    if (page !== this.#options.page && !kept) {
      // The server's own page would have no way in. Its code still works in another browser.
      link.close();
      this.#show({ kind: "trouble", problem: "storage", server });
      return;
    }
    this.#returnKey = returnKey ?? this.#returnKey;
    await link.kept();
    if (attempt.signal.aborted) {
      link.close();
      return;
    }
    this.#waiting = { server };
    if (page !== this.#options.page) {
      attempt.abort();
      this.#options.openPage(page, server);
      return;
    }
    this.#link = link;
    link.watch((state) => {
      if (!attempt.signal.aborted) {
        this.#state = state;
        this.#show({ kind: "paired", server, state });
      }
    });
    void link.over.then((how) => {
      if (attempt.signal.aborted || this.#left) {
        return;
      }
      if (how === "replaced") {
        // Coming back by itself would only take the connection from the other tab again.
        this.#show({ kind: "trouble", problem: "elsewhere", server });
        return;
      }
      void this.#return(server);
    });
  }

  /** Comes back after the connection was lost: a phone that slept, a server that was restarted. */
  async #return(server: SetupServer): Promise<void> {
    const attempt = this.#begin();
    const returnKey = this.#returnKey;
    if (returnKey === undefined) {
      this.#show({ kind: "code", server });
      return;
    }
    this.#show({ again: true, kind: "connecting", server });
    const wait =
      this.#options.wait ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
    let last: unknown = new PairingError("lost");
    for (const delay of this.#options.retryDelaysMs ?? RETRY_DELAYS_MS) {
      await wait(delay);
      if (attempt.signal.aborted) {
        return;
      }
      try {
        const link = await this.#options.connect(server, "return", returnKey, attempt.signal);
        await this.#welcomed(server, link, attempt);
        return;
      } catch (error) {
        last = error;
        if (attempt.signal.aborted) {
          return;
        }
        if (this.#refused(server, error)) {
          break;
        }
      }
    }
    this.#failed(server, last instanceof PairingError ? new PairingError("lost") : last);
  }

  #show(view: SetupView): void {
    this.#view = view;
    for (const listener of [...this.#listeners]) {
      listener();
    }
  }
}
