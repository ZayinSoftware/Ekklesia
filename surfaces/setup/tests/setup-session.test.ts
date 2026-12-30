import {
  createReturnKey,
  PairingError,
  type PairingSecretKind,
  type ServerLink,
  type SetupRequest,
  type SetupServer,
  type SetupState,
} from "@ekklesia/setup-link";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type Connect, UnreachableError, UnsupportedBrowserError } from "../src/connection.js";
import { createReturnKeys, type ReturnKeys } from "../src/return-keys.js";
import { SetupSession, type SetupSessionOptions } from "../src/setup-session.js";

const SERVER: SetupServer = { address: "192.168.1.20", port: 8443 };
const CODE = "R3HNV6EC";
const KEY = createReturnKey();
const START: SetupState = { stage: "start" };

/**
 * A server in one variable: what it answers to the next attempts, and what it was asked. `slowly` holds
 * back its welcome, or its word that the code is used up.
 */
function fakeServer(
  page = "main",
  slowly: { ready?: Promise<void>; welcome?: Promise<void> } = {},
) {
  const asked: [PairingSecretKind, string][] = [];
  const links: ServerLink[] = [];
  const answers: (Error | "pair")[] = [];
  const requests: SetupRequest[] = [];
  let drop: (how: "lost" | "replaced") => void = () => undefined;
  let say: (state: SetupState) => void = () => undefined;
  const link = (kind: PairingSecretKind, signal: AbortSignal): ServerLink => {
    const over = new Promise<"lost" | "replaced">((resolve) => {
      drop = resolve;
    });
    const made: ServerLink = {
      ask: async (request) => {
        // As the real one: a visit that was called off has no connection any more.
        if (signal.aborted) {
          throw new PairingError("lost");
        }
        requests.push(request);
        if (request.ask === "again") {
          throw new PairingError("lost");
        }
        return { ok: true };
      },
      close: vi.fn(),
      kept: vi.fn(async () => slowly.ready),
      over,
      watch: (listener) => {
        say = listener;
        listener(START);
      },
      welcome: { kind: "welcome", page, ...(kind === "code" ? { returnKey: KEY } : {}) },
    };
    links.push(made);
    return made;
  };
  const connect: Connect = async (_server, kind, secret, signal) => {
    asked.push([kind, secret]);
    const answer = answers.shift() ?? "pair";
    if (answer !== "pair") {
      throw answer;
    }
    await slowly.welcome;
    return link(kind, signal);
  };
  return {
    answers,
    asked,
    connect,
    drop: (how: "lost" | "replaced") => drop(how),
    links,
    requests,
    say: (state: SetupState) => say(state),
  };
}

function memoryStorage(): Storage {
  const kept = new Map<string, string>();
  return {
    getItem: (name: string) => kept.get(name) ?? null,
    removeItem: (name: string) => kept.delete(name),
    setItem: (name: string, value: string) => kept.set(name, value),
  } as unknown as Storage;
}

const keepsNothing = () =>
  createReturnKeys(() => {
    throw new Error("This browser keeps nothing.");
  });

let returnKeys: ReturnKeys;
let openPage: ReturnType<typeof vi.fn<SetupSessionOptions["openPage"]>>;

function visit(connect: Connect, options: Partial<SetupSessionOptions> = {}): SetupSession {
  return new SetupSession({
    connect,
    openPage,
    page: "main",
    returnKeys,
    wait: async () => undefined,
    ...options,
  });
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  const storage = memoryStorage();
  returnKeys = createReturnKeys(() => storage);
  openPage = vi.fn();
});

describe("a visit to the setup page", () => {
  it("does nothing without a server's link", () => {
    const { asked, connect } = fakeServer();
    const session = visit(connect);
    for (const fragment of ["", "#", "#church.example", "#0.0.0.0"]) {
      session.open(fragment);
      expect(session.view()).toEqual({ kind: "no-server" });
    }
    expect(asked).toEqual([]);
  });

  it("asks for the code after the printed link, and pairs with it", async () => {
    const { asked, connect } = fakeServer();
    const session = visit(connect);
    session.open("#192.168.1.20");
    expect(session.view()).toEqual({ kind: "code", server: SERVER });
    session.enter(CODE);
    expect(session.view()).toEqual({ again: false, kind: "connecting", server: SERVER });
    await settled();
    expect(session.view()).toEqual({ kind: "paired", server: SERVER, state: START });
    expect(asked).toEqual([["code", CODE]]);
    expect(returnKeys.read(SERVER)).toBe(KEY);
  });

  it("pairs at once with a scanned code", async () => {
    const { asked, connect } = fakeServer();
    const session = visit(connect);
    session.open(`#192.168.1.20/${CODE}`);
    await settled();
    expect(session.view().kind).toBe("paired");
    expect(asked).toEqual([["code", CODE]]);
  });

  it("sends a server on the internet nothing before the person said that it is theirs", async () => {
    const { asked, connect } = fakeServer();
    const session = visit(connect);
    session.open(`#203.0.113.7/${CODE}`);
    await settled();
    expect(session.view()).toEqual({
      kind: "confirm",
      server: { address: "203.0.113.7", port: 8443 },
    });
    expect(asked).toEqual([]);
    session.confirm();
    await settled();
    expect(session.view().kind).toBe("paired");
  });

  it.each([
    "mismatch",
    "ended",
  ] as const)("asks for the code again when it is %s", async (reason) => {
    const { answers, asked, connect } = fakeServer();
    answers.push(new PairingError(reason));
    const session = visit(connect);
    session.open(`#192.168.1.20/${CODE}`);
    await settled();
    expect(session.view()).toEqual({ kind: "code", problem: reason, server: SERVER });
    session.enter("AAAAAAAA");
    await settled();
    expect(session.view().kind).toBe("paired");
    expect(asked).toEqual([
      ["code", CODE],
      ["code", "AAAAAAAA"],
    ]);
  });

  it.each([
    ["busy", new PairingError("busy")],
    ["lost", new PairingError("lost")],
    ["lost", new Error("anything else")],
    ["unreachable", new UnreachableError()],
    ["unsupported", new UnsupportedBrowserError()],
  ] as const)("names the trouble (%s), and tries again with the same code", async (problem, error) => {
    const { answers, asked, connect } = fakeServer();
    answers.push(error);
    const session = visit(connect);
    session.open(`#192.168.1.20/${CODE}`);
    await settled();
    expect(session.view()).toEqual({ kind: "trouble", problem, server: SERVER });
    session.retry();
    await settled();
    expect(session.view().kind).toBe("paired");
    expect(asked).toEqual([
      ["code", CODE],
      ["code", CODE],
    ]);
  });

  it("comes back with its own key, without asking", async () => {
    const { asked, connect } = fakeServer();
    returnKeys.keep(SERVER, KEY);
    const session = visit(connect);
    session.open("#192.168.1.20");
    await settled();
    expect(session.view().kind).toBe("paired");
    expect(asked).toEqual([["return", KEY]]);
  });

  it("forgets the key of a setup that is over, and goes on with the new code", async () => {
    const { answers, asked, connect } = fakeServer();
    returnKeys.keep(SERVER, createReturnKey());
    answers.push(new PairingError("ended"));
    const session = visit(connect);
    session.open(`#192.168.1.20/${CODE}`);
    await settled();
    expect(session.view().kind).toBe("paired");
    expect(asked.map(([kind]) => kind)).toEqual(["return", "code"]);
    expect(returnKeys.read(SERVER)).toBe(KEY);

    returnKeys.keep(SERVER, createReturnKey());
    answers.push(new PairingError("mismatch"));
    session.open("#192.168.1.20");
    await settled();
    expect(session.view()).toEqual({ kind: "code", server: SERVER });
    expect(returnKeys.read(SERVER)).toBeUndefined();
  });

  it("keeps its key when the network was the trouble", async () => {
    const { answers, connect } = fakeServer();
    returnKeys.keep(SERVER, KEY);
    answers.push(new UnreachableError());
    const session = visit(connect);
    session.open("#192.168.1.20");
    await settled();
    expect(session.view()).toEqual({ kind: "trouble", problem: "unreachable", server: SERVER });
    expect(returnKeys.read(SERVER)).toBe(KEY);
  });

  it("comes back by itself after the connection was lost, also where nothing can be kept", async () => {
    returnKeys = keepsNothing();
    const { answers, asked, connect, drop } = fakeServer();
    const session = visit(connect);
    session.open(`#192.168.1.20/${CODE}`);
    await settled();
    const views: string[] = [];
    session.subscribe(() => views.push(session.view().kind));
    answers.push(new UnreachableError(), new PairingError("lost"));
    drop("lost");
    await settled();
    expect(views).toEqual(["connecting", "paired"]);
    expect(asked.slice(1)).toEqual([
      ["return", KEY],
      ["return", KEY],
      ["return", KEY],
    ]);
  });

  it("waits minutes for a server that was restarted", async () => {
    const { answers, connect, drop } = fakeServer();
    const waited: number[] = [];
    const session = visit(connect, { wait: async (ms) => void waited.push(ms) });
    session.open(`#192.168.1.20/${CODE}`);
    await settled();
    answers.push(...Array.from({ length: 20 }, () => new UnreachableError()));
    drop("lost");
    await settled();
    expect(session.view().kind).toBe("paired");
    expect(waited.reduce((sum, ms) => sum + ms, 0)).toBeGreaterThan(150_000);
  });

  it("stops trying after a while, and says so", async () => {
    const { answers, connect, drop } = fakeServer();
    const session = visit(connect, { retryDelaysMs: [0, 0] });
    session.open(`#192.168.1.20/${CODE}`);
    await settled();
    answers.push(new UnreachableError(), new UnreachableError());
    drop("lost");
    await settled();
    expect(session.view()).toEqual({ kind: "trouble", problem: "unreachable", server: SERVER });
  });

  it("comes back when the person tries again after that, also where nothing can be kept", async () => {
    returnKeys = keepsNothing();
    const { answers, asked, connect, drop } = fakeServer();
    const session = visit(connect, { retryDelaysMs: [0, 0] });
    session.open(`#192.168.1.20/${CODE}`);
    await settled();
    answers.push(new UnreachableError(), new UnreachableError());
    drop("lost");
    await settled();
    expect(session.view().kind).toBe("trouble");
    session.retry();
    await settled();
    expect(session.view().kind).toBe("paired");
    // The code is used up, so only the key opens it.
    expect(asked.map(([kind]) => kind)).toEqual(["code", "return", "return", "return"]);
    expect(asked.at(-1)).toEqual(["return", KEY]);
  });

  it("keeps the key also when the word that the code is used up got lost", async () => {
    returnKeys = keepsNothing();
    const { asked, connect } = fakeServer("main", {
      ready: Promise.reject(new PairingError("lost")),
    });
    const session = visit(connect);
    session.open(`#192.168.1.20/${CODE}`);
    await settled();
    expect(session.view()).toEqual({ kind: "trouble", problem: "lost", server: SERVER });
    session.retry();
    await settled();
    expect(asked).toEqual([
      ["code", CODE],
      ["return", KEY],
    ]);
  });

  it("never offers one server's key to another", async () => {
    returnKeys = keepsNothing();
    const { asked, connect } = fakeServer();
    const session = visit(connect);
    session.open(`#192.168.1.20/${CODE}`);
    await settled();
    session.open("#192.168.1.21");
    await settled();
    expect(session.view()).toMatchObject({ kind: "code", server: { address: "192.168.1.21" } });
    expect(asked).toEqual([["code", CODE]]);
  });

  it("asks for the code once the server no longer knows the key", async () => {
    const { answers, asked, connect, drop } = fakeServer();
    const session = visit(connect);
    session.open(`#192.168.1.20/${CODE}`);
    await settled();
    answers.push(new PairingError("ended"));
    drop("lost");
    await settled();
    expect(session.view()).toEqual({ kind: "trouble", problem: "lost", server: SERVER });
    session.retry();
    expect(session.view()).toEqual({ kind: "code", server: SERVER });
    expect(asked.map(([kind]) => kind)).toEqual(["code", "return"]);
  });

  it("keeps its key when the server is only busy", async () => {
    const { answers, connect } = fakeServer();
    returnKeys.keep(SERVER, KEY);
    answers.push(new PairingError("busy"));
    const session = visit(connect);
    session.open("#192.168.1.20");
    await settled();
    expect(session.view()).toEqual({ kind: "trouble", problem: "busy", server: SERVER });
    expect(returnKeys.read(SERVER)).toBe(KEY);
  });

  it("does not take the connection back from another tab by itself", async () => {
    const { asked, connect, drop } = fakeServer();
    const session = visit(connect);
    session.open(`#192.168.1.20/${CODE}`);
    await settled();
    drop("replaced");
    await settled();
    expect(session.view()).toEqual({ kind: "trouble", problem: "elsewhere", server: SERVER });
    expect(asked).toHaveLength(1);
    session.retry();
    await settled();
    expect(session.view().kind).toBe("paired");
    expect(asked[1]).toEqual(["return", KEY]);
  });

  it("opens the page that the server needs, once its key is kept", async () => {
    const { connect } = fakeServer("0.2.12");
    const session = visit(connect);
    session.open(`#192.168.1.20/${CODE}`);
    await settled();
    expect(openPage).toHaveBeenCalledExactlyOnceWith("0.2.12", SERVER);
    expect(returnKeys.read(SERVER)).toBe(KEY);
  });

  it("does not use up the code when the other page would have no way in", async () => {
    returnKeys = keepsNothing();
    const { connect } = fakeServer("0.2.12");
    const session = visit(connect);
    session.open(`#192.168.1.20/${CODE}`);
    await settled();
    expect(openPage).not.toHaveBeenCalled();
    expect(session.view()).toEqual({ kind: "trouble", problem: "storage", server: SERVER });
  });

  it("shows how far the server is, and hands on what the page asks", async () => {
    const { connect, requests, say } = fakeServer();
    const session = visit(connect);
    session.open(`#192.168.1.20/${CODE}`);
    await settled();
    expect(await session.ask({ ask: "reach", reach: "trial" })).toEqual({ ok: true });
    // An answer that never came is no answer: what became of the request, the next state says.
    expect(await session.ask({ ask: "again" })).toBeUndefined();
    expect(requests.map(({ ask }) => ask)).toEqual(["reach", "again"]);
    say({ job: "install", stage: "working" });
    expect(session.view()).toMatchObject({ state: { stage: "working" } });
  });

  it("remembers how far setup was while the connection is away, and forgets another server's", async () => {
    const { answers, connect, drop, say } = fakeServer();
    const session = visit(connect, { retryDelaysMs: [0] });
    session.open(`#192.168.1.20/${CODE}`);
    await settled();
    say({ stage: "account" });
    answers.push(new UnreachableError());
    drop("lost");
    await settled();
    expect(session.view().kind).toBe("trouble");
    expect(session.state()).toEqual({ stage: "account" });
    session.open("#192.168.1.21");
    expect(session.state()).toBeUndefined();
  });

  it("stays as it is when setup is over, and does not come back", async () => {
    const { asked, connect, drop, requests, say } = fakeServer();
    const session = visit(connect);
    session.open(`#192.168.1.20/${CODE}`);
    await settled();
    say({ stage: "ready" });
    session.leave();
    expect(requests).toEqual([{ ask: "leave" }]);
    await settled();
    drop("lost");
    await settled();
    expect(session.view()).toMatchObject({ kind: "paired", state: { stage: "ready" } });
    expect(asked).toHaveLength(1);
    expect(returnKeys.read(SERVER)).toBeUndefined();
  });

  it("keeps the way back when the server did not hear that setup is over", async () => {
    const { connect, drop, say } = fakeServer();
    const unheard: Connect = async (...given) => ({
      ...(await connect(...given)),
      ask: async () => {
        throw new PairingError("lost");
      },
    });
    const session = visit(unheard);
    session.open(`#192.168.1.20/${CODE}`);
    await settled();
    say({ stage: "ready" });
    session.leave();
    drop("lost");
    await settled();
    expect(session.view()).toMatchObject({ kind: "paired", state: { stage: "ready" } });
    expect(returnKeys.read(SERVER)).toBe(KEY);
  });

  it("leaves one server for another when a second link is opened", async () => {
    const signals: AbortSignal[] = [];
    const connect: Connect = (_server, _kind, _secret, signal) => {
      signals.push(signal);
      return new Promise(() => undefined);
    };
    const session = visit(connect);
    session.open(`#192.168.1.20/${CODE}`);
    session.open("#192.168.1.21");
    expect(signals.map((signal) => signal.aborted)).toEqual([true]);
    expect(session.view()).toMatchObject({ kind: "code", server: { address: "192.168.1.21" } });
  });

  it.each([
    ["welcome", "main"],
    ["welcome", "0.2.12"],
    ["ready", "main"],
    ["ready", "0.2.12"],
  ] as const)("leaves one server for another also when its %s comes late (page %s)", async (late, page) => {
    let arrive: () => void = () => undefined;
    const { asked, connect, links } = fakeServer(page, {
      [late]: new Promise<void>((resolve) => {
        arrive = resolve;
      }),
    });
    const session = visit(connect);
    session.open(`#192.168.1.20/${CODE}`);
    await settled();
    session.open("#192.168.1.21");
    const now = session.view();
    expect(now).toMatchObject({ kind: "code", server: { address: "192.168.1.21" } });
    arrive();
    await settled();
    expect(session.view()).toBe(now);
    expect(openPage).not.toHaveBeenCalled();
    expect(links).toHaveLength(1);
    expect(links[0]?.close).toHaveBeenCalledOnce();
    // The code is used up only for a browser that stayed.
    expect(links[0]?.kept).toHaveBeenCalledTimes(late === "ready" ? 1 : 0);
    session.enter("AAAAAAAA");
    expect(session.view()).toMatchObject({ server: { address: "192.168.1.21" } });
    expect(asked.at(-1)).toEqual(["code", "AAAAAAAA"]);
  });
});
