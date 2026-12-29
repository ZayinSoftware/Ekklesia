import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  type PairedRequest,
  type PairingFailure,
  type PairingSecretKind,
  pairOver,
  type ServerLink,
  type SetupAnswer,
  type SetupRequest,
  type SetupState,
  serverAnswer,
  TRANSPORT_FINGERPRINT,
} from "@ekklesia/setup-link";
import { type DataChannel, PeerConnection } from "node-datachannel";
import { afterEach, describe, expect, it } from "vitest";
import {
  listenForSetup,
  MAX_WAITING_PER_HOST,
  PairingDesk,
  type PairingDeskOptions,
  SAVE_TRIES,
  type SetupDoor,
  type SetupListener,
} from "../src/index.js";

/**
 * The connector over real WebRTC on this computer, with the library's own client in the browser's
 * place. The setup page's tests do the same with real browsers.
 */
const CODE = "R3HNV6EC";
const ADDRESS = "127.0.0.1";
const open: { close(): void }[] = [];
const kept: unknown[] = [];

afterEach(() => {
  for (const thing of open.splice(0).reverse()) {
    thing.close();
  }
  kept.length = 0;
});

/** The installer, for as long as a test needs one. */
class FakeDoor implements SetupDoor {
  readonly asked: SetupRequest[] = [];
  readonly paired: PairedRequest[] = [];
  /** What each request was, in the order they came. */
  readonly order: string[] = [];
  /** How often it is too busy to keep a browser that paired. */
  busy = 0;
  readonly #listeners = new Set<(state: SetupState) => void>();
  answer: SetupAnswer = { ok: true };
  state: SetupState = { stage: "start" };
  ask(request: PairedRequest | SetupRequest): Promise<SetupAnswer> {
    this.order.push(request.ask);
    if (request.ask === "paired") {
      this.paired.push(request);
      if (this.busy > 0) {
        this.busy -= 1;
        return Promise.resolve({ ok: false, problem: "busy" });
      }
    } else {
      this.asked.push(request);
    }
    return Promise.resolve(this.answer);
  }
  watch(listener: (state: SetupState) => void): () => void {
    this.#listeners.add(listener);
    listener(this.state);
    return () => this.#listeners.delete(listener);
  }
  get watched(): number {
    return this.#listeners.size;
  }
  say(state: SetupState): void {
    this.state = state;
    for (const listener of this.#listeners) {
      listener(state);
    }
  }
  close(): void {}
}

let nextPort = 18_443;
async function serve(options: Partial<PairingDeskOptions> = {}): Promise<{
  desk: PairingDesk;
  door: FakeDoor;
  listener: SetupListener;
  paired: () => number;
}> {
  const door = new FakeDoor();
  const desk = await PairingDesk.open({ code: CODE, ...options });
  let count = 0;
  nextPort += 1;
  const listener = listenForSetup({
    address: ADDRESS,
    desk,
    door,
    page: "main",
    paired: () => {
      count += 1;
    },
    port: nextPort,
  });
  open.push(listener);
  return { desk, door, listener, paired: () => count };
}

/** An open data channel to the listener, or `undefined` when nothing answers for `waitMs`. */
async function connect(
  port: number,
  label = "setup",
  waitMs = 5000,
): Promise<DataChannel | undefined> {
  const peer = new PeerConnection("browser", { bindAddress: ADDRESS, iceServers: [] });
  const channel = peer.createDataChannel(label);
  kept.push(peer, channel);
  open.push(peer);
  const offer = peer.localDescription()?.sdp ?? "";
  peer.setRemoteDescription(serverAnswer(offer, { address: ADDRESS, port }), "answer");
  return new Promise((resolve) => {
    const late = setTimeout(() => resolve(undefined), waitMs);
    channel.onOpen(() => {
      clearTimeout(late);
      resolve(channel);
    });
  });
}

async function pair(port: number, secret: string, kind: PairingSecretKind = "code") {
  const channel = await connect(port);
  if (!channel) {
    throw new Error("Nothing answered.");
  }
  const conversation = pairOver(
    {
      close: () => channel.close(),
      sendPiece: (piece) => channel.sendMessageBinary(piece),
      sendText: (text) => channel.sendMessage(text),
    },
    kind,
    secret,
  );
  channel.onMessage((message) =>
    typeof message === "string"
      ? conversation.text(message)
      : conversation.piece(new Uint8Array(message as ArrayBuffer)),
  );
  channel.onClosed(() => conversation.ended());
  return conversation.paired;
}

const failure = (attempt: Promise<ServerLink>): Promise<PairingFailure | "paired"> =>
  attempt.then(
    () => "paired" as const,
    (error: { reason: PairingFailure }) => error.reason,
  );

async function until(check: () => boolean): Promise<void> {
  for (let time = 0; time < 200 && !check(); time += 1) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  expect(check()).toBe(true);
}

describe("the connector on the network", () => {
  it("has the transport certificate the page expects", () => {
    const certificate = readFileSync(new URL("../transport/transport.crt", import.meta.url));
    expect(new X509Certificate(certificate).fingerprint256).toBe(TRANSPORT_FINGERPRINT);
  });

  it("pairs one browser, lets it come back, and nobody else in", async () => {
    const { desk, listener, paired } = await serve();
    const first = await pair(listener.port, CODE);
    expect(first.welcome.page).toBe("main");
    const returnKey = first.welcome.returnKey ?? "";
    expect(desk.codeWorks).toBe(true);
    await first.kept();
    await until(() => paired() === 1);
    expect(await failure(pair(listener.port, CODE))).toBe("ended");

    const again = await pair(listener.port, returnKey, "return");
    expect(again.welcome).toEqual({ kind: "welcome", page: "main" });
    await again.kept();
    await until(() => paired() === 2);
    // The connection it had before has ended, and knows why.
    expect(await first.over).toBe("replaced");
    expect(await failure(pair(listener.port, CODE, "return"))).toBe("mismatch");
  });

  it("has the installer keep that browser's way back, once, and lets it in after a restart", async () => {
    const { door, listener } = await serve();
    const link = await pair(listener.port, CODE);
    expect(door.paired).toEqual([]);
    await link.kept();
    await until(() => door.paired.length === 1);
    const returnKey = link.welcome.returnKey ?? "";
    await (await pair(listener.port, returnKey, "return")).kept();
    listener.close();

    const [{ ask: _ask, ...back }] = door.paired as [PairedRequest];
    const after = await serve({ back, code: undefined });
    expect(await failure(pair(after.listener.port, CODE))).toBe("ended");
    const again = await pair(after.listener.port, returnKey, "return");
    await again.kept();
    await until(() => after.paired() === 1);
    expect(door.paired).toHaveLength(1);
    expect(after.door.paired).toEqual([]);
  });

  it("has the installer keep that browser before it asks for anything, though it takes a while", async () => {
    const { door, listener } = await serve();
    door.busy = 2;
    const link = await pair(listener.port, CODE);
    await link.kept();
    expect(await link.ask({ ask: "reach", reach: "trial" })).toEqual({ ok: true });
    expect(door.order).toEqual(["paired", "paired", "paired", "reach"]);
  });

  it("asks for nothing before the installer has kept that browser, however often it can't", async () => {
    const { door, listener } = await serve();
    door.busy = SAVE_TRIES + 1;
    const link = await pair(listener.port, CODE);
    await link.kept();
    const ask = () => link.ask({ ask: "reach", reach: "trial" });
    // The page says that this didn't work, and nothing was begun that a restart would leave behind.
    expect(await ask()).toEqual({ ok: false, problem: "busy" });
    expect(door.order).toEqual(Array.from({ length: SAVE_TRIES }, () => "paired"));
    // The person tries again.
    expect(await ask()).toEqual({ ok: true });
    expect(door.order.slice(SAVE_TRIES)).toEqual(["paired", "paired", "reach"]);
    expect(await ask()).toEqual({ ok: true });
    expect(door.order.slice(SAVE_TRIES)).toEqual(["paired", "paired", "reach", "reach"]);

    listener.close();
    const { ask: _ask, ...back } = door.paired.at(-1) as PairedRequest;
    const after = await serve({ back, code: undefined });
    const again = await pair(after.listener.port, link.welcome.returnKey ?? "", "return");
    await again.kept();
    expect(await again.ask({ ask: "reach", reach: "trial" })).toEqual({ ok: true });
    expect(after.door.order).toEqual(["reach"]);
  });

  it("has the installer keep that browser when it comes back first, on whichever connection", async () => {
    const { door, listener } = await serve();
    door.busy = SAVE_TRIES + 1;
    const link = await pair(listener.port, CODE);
    await link.kept();
    await until(() => door.order.length === SAVE_TRIES);
    const again = await pair(listener.port, link.welcome.returnKey ?? "", "return");
    await again.kept();
    expect(await again.ask({ ask: "reach", reach: "trial" })).toEqual({ ok: true });
    expect(door.order.slice(SAVE_TRIES)).toEqual(["paired", "paired", "reach"]);
    // Each time it is the same one, which is the one that this browser has.
    expect(new Set(door.paired.map(({ registration }) => registration)).size).toBe(1);
  });

  it("tells the browser that does the setup how far it is, and hands on what it asks", async () => {
    const { door, listener } = await serve();
    const link = await pair(listener.port, CODE);
    const heard: SetupState[] = [];
    link.watch((state) => heard.push(state));
    // Nothing is said, and nothing can be asked, before the browser is the one.
    expect(door.watched).toBe(0);
    await link.kept();
    await until(() => heard.length === 1);
    expect(heard).toEqual([{ stage: "start" }]);

    door.answer = { ok: false, problem: "stage" };
    expect(await link.ask({ ask: "reach", reach: "trial" })).toEqual(door.answer);
    expect(door.asked).toEqual([{ ask: "reach", reach: "trial" }]);
    door.say({ job: "install", stage: "working" });
    await until(() => heard.length === 2);

    // Coming back starts with the state as it is now, and the connection before hears no more.
    const again = await pair(listener.port, link.welcome.returnKey ?? "", "return");
    await again.kept();
    await until(() => door.watched === 1);
    const later: SetupState[] = [];
    again.watch((state) => later.push(state));
    await until(() => later.length === 1);
    expect(later).toEqual([{ job: "install", stage: "working" }]);
    expect(await link.over).toBe("replaced");
    await expect(link.ask({ ask: "again" })).rejects.toThrow("lost");
  });

  it("ends the connection of a browser that asks before it is the one, or for something unknown", async () => {
    const { door, listener } = await serve();
    const early = await pair(listener.port, CODE);
    await expect(early.ask({ ask: "again" })).rejects.toThrow("lost");
    const link = await pair(listener.port, CODE);
    await link.kept();
    await expect(link.ask({ ask: "run", command: "id" } as never)).rejects.toThrow("lost");
    expect(await link.over).toBe("lost");
    expect(door.asked).toEqual([]);
  });

  it("tells a wrong code apart, and stops after five", async () => {
    const { listener } = await serve();
    for (let time = 0; time < 5; time += 1) {
      expect(await failure(pair(listener.port, "AAAAAAAA"))).toBe("mismatch");
    }
    expect(await failure(pair(listener.port, CODE))).toBe("ended");
  });

  it("ends a connection that says something else, without a word", async () => {
    const { desk, listener } = await serve({ tries: 1 });
    for (const say of [
      (channel: DataChannel) => channel.sendMessage("GET / HTTP/1.1"),
      (channel: DataChannel) => channel.sendMessage("x".repeat(10_000)),
      (channel: DataChannel) => channel.sendMessageBinary(new Uint8Array([0, 1, 2])),
    ]) {
      const channel = await connect(listener.port);
      const heard: unknown[] = [];
      let over = false;
      channel?.onMessage((message) => heard.push(message));
      channel?.onClosed(() => {
        over = true;
      });
      if (channel) {
        say(channel);
      }
      await until(() => over);
      expect(heard).toEqual([]);
    }
    expect(desk.codeWorks).toBe(true);
    expect(await failure(pair(listener.port, CODE))).toBe("paired");
  });

  it("keeps only a few waiting connections from one address", async () => {
    const { listener } = await serve();
    const waiting = await Promise.all(
      Array.from({ length: MAX_WAITING_PER_HOST + 2 }, () => connect(listener.port, "setup", 2500)),
    );
    expect(waiting.filter((channel) => channel !== undefined)).toHaveLength(MAX_WAITING_PER_HOST);
  });

  it("answers nothing once it has closed", async () => {
    const { listener } = await serve();
    const link = await pair(listener.port, CODE);
    listener.close();
    expect(await link.over).toBe("lost");
    expect(await connect(listener.port, "setup", 1500)).toBeUndefined();
  });
});
