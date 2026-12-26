import {
  createReturnKey,
  PairingError,
  type PairingSecretKind,
  type ServerLink,
  type SetupServer,
} from "@ekklesia/setup-link";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type Connect, UnreachableError, UnsupportedBrowserError } from "../src/connection.js";
import { createReturnKeys, type ReturnKeys } from "../src/return-keys.js";
import { SetupSession, type SetupSessionOptions } from "../src/setup-session.js";

const SERVER: SetupServer = { address: "192.168.1.20", port: 8443 };
const CODE = "R3HNV6EC";
const KEY = createReturnKey();

/** A server in one variable: what it answers to the next attempts, and what it was asked. */
function fakeServer(page = "main") {
  const asked: [PairingSecretKind, string][] = [];
  const answers: (Error | "pair")[] = [];
  let drop: (how: "lost" | "replaced") => void = () => undefined;
  const link = (kind: PairingSecretKind): ServerLink => {
    const over = new Promise<"lost" | "replaced">((resolve) => {
      drop = resolve;
    });
    return {
      close: vi.fn(),
      kept: vi.fn(async () => undefined),
      over,
      welcome: { kind: "welcome", page, ...(kind === "code" ? { returnKey: KEY } : {}) },
    };
  };
  const connect: Connect = async (_server, kind, secret) => {
    asked.push([kind, secret]);
    const answer = answers.shift() ?? "pair";
    if (answer !== "pair") {
      throw answer;
    }
    return link(kind);
  };
  return { answers, asked, connect, drop: (how: "lost" | "replaced") => drop(how) };
}

function memoryStorage(): Storage {
  const kept = new Map<string, string>();
  return {
    getItem: (name: string) => kept.get(name) ?? null,
    removeItem: (name: string) => kept.delete(name),
    setItem: (name: string, value: string) => kept.set(name, value),
  } as unknown as Storage;
}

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
    expect(session.view()).toEqual({ kind: "paired", server: SERVER });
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
    returnKeys = createReturnKeys(() => {
      throw new Error("This browser keeps nothing.");
    });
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
    returnKeys = createReturnKeys(() => {
      throw new Error("This browser keeps nothing.");
    });
    const { connect } = fakeServer("0.2.12");
    const session = visit(connect);
    session.open(`#192.168.1.20/${CODE}`);
    await settled();
    expect(openPage).not.toHaveBeenCalled();
    expect(session.view()).toEqual({ kind: "trouble", problem: "storage", server: SERVER });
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
});
