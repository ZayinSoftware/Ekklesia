import { describe, expect, it } from "vitest";
import {
  createReturnKey,
  MAX_MESSAGE,
  MAX_TRANSPORT_MESSAGE,
  openSecureChannel,
  type SecureChannel,
  SecureChannelError,
} from "../src/index.js";

interface Side {
  readonly channel: SecureChannel;
  readonly received: unknown[];
  readonly errors: unknown[];
  readonly pieces: Uint8Array[];
}

async function side(which: "browser" | "server", key: string): Promise<Side> {
  const [received, errors, pieces]: [unknown[], unknown[], Uint8Array[]] = [[], [], []];
  const channel = await openSecureChannel(key, which, {
    failed: (error) => errors.push(error),
    receive: (message) => {
      received.push(message);
    },
    send: (piece) => pieces.push(piece),
  });
  return { channel, errors, pieces, received };
}

async function pair(key = createReturnKey()): Promise<{ browser: Side; server: Side }> {
  return { browser: await side("browser", key), server: await side("server", key) };
}

const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 50));

async function deliver(from: Side, to: Side, pieces = from.pieces.splice(0)): Promise<void> {
  for (const piece of pieces) {
    to.channel.take(piece);
  }
  await settled();
}

describe("the encrypted channel", () => {
  it("carries messages both ways, in order", async () => {
    const { browser, server } = await pair();
    await Promise.all([1, 2, 3].map((n) => browser.channel.send({ n })));
    await server.channel.send("hello");
    await deliver(browser, server);
    await deliver(server, browser);
    expect(server.received).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
    expect(browser.received).toEqual(["hello"]);
    expect([...browser.errors, ...server.errors]).toEqual([]);
  });

  it("carries a long message in pieces every browser takes", async () => {
    const { browser, server } = await pair();
    const text = "ä€".repeat(100_000);
    await browser.channel.send({ text });
    expect(browser.pieces.length).toBeGreaterThan(30);
    expect(Math.max(...browser.pieces.map((piece) => piece.length))).toBe(MAX_TRANSPORT_MESSAGE);
    await deliver(browser, server);
    expect(server.received).toEqual([{ text }]);
  });

  it("does not send a message that the other side would refuse", async () => {
    const { browser } = await pair();
    await expect(browser.channel.send("a".repeat(MAX_MESSAGE))).rejects.toThrow(RangeError);
    expect(browser.pieces).toEqual([]);
    await browser.channel.send("short");
    expect(browser.pieces).toHaveLength(1);
  });

  it("shows nothing of a message on the way", async () => {
    const { browser } = await pair();
    await browser.channel.send({ password: "correct horse battery" });
    expect(Buffer.concat(browser.pieces).toString("latin1")).not.toMatch(/password|correct/);
  });

  it.each([
    [
      "changed",
      ([first = new Uint8Array(), ...rest]: Uint8Array[]) => [
        first.map((byte, index) => (index === 5 ? byte ^ 1 : byte)),
        ...rest,
      ],
    ],
    ["repeated", (pieces: Uint8Array[]) => [pieces[0], pieces[0]] as Uint8Array[]],
    ["dropped", (pieces: Uint8Array[]) => pieces.slice(1)],
    ["reordered", (pieces: Uint8Array[]) => [...pieces].reverse()],
    ["emptied", () => [new Uint8Array()]],
    ["replaced", () => [Uint8Array.of(0, 1, 2, 3)]],
    ["marked as something else", () => [Uint8Array.of(7, 1, 2, 3)]],
    ["promised to go on", () => [Uint8Array.of(1, 1, 2, 3)]],
    ["too long for one piece", () => [new Uint8Array(MAX_TRANSPORT_MESSAGE + 1)]],
  ])("ends when a message was %s", async (_name, disturb) => {
    const { browser, server } = await pair();
    await browser.channel.send("first");
    await browser.channel.send("second");
    await deliver(browser, server, disturb(browser.pieces.splice(0)));
    expect(server.errors).toHaveLength(1);
    expect(server.errors[0]).toBeInstanceOf(SecureChannelError);
    expect(server.received.length).toBeLessThan(2);
    await browser.channel.send("third");
    await deliver(browser, server);
    expect(server.received.length).toBeLessThan(2);
    await expect(server.channel.send("more")).rejects.toThrow(SecureChannelError);
  });

  it("ends when a message never does", async () => {
    const { server } = await pair();
    const piece = new Uint8Array(MAX_TRANSPORT_MESSAGE).fill(1);
    for (let sent = 0; sent < 70; sent += 1) {
      server.channel.take(piece);
    }
    await settled();
    expect(server.errors).toHaveLength(1);
  });

  it("does not take its own messages for the other side's, or another connection's", async () => {
    const { browser, server } = await pair();
    await browser.channel.send("hello");
    const own = [...browser.pieces];
    await deliver(browser, browser, own);
    expect(browser.errors).toHaveLength(1);
    const other = await pair();
    await deliver(browser, other.server, own);
    expect(other.server.errors).toHaveLength(1);
    expect([...browser.received, ...other.server.received, ...server.received]).toEqual([]);
  });

  it("ends when a message can't be handled", async () => {
    const key = createReturnKey();
    const browser = await side("browser", key);
    const errors: unknown[] = [];
    const server = await openSecureChannel(key, "server", {
      failed: (error) => errors.push(error),
      receive: () => Promise.reject(new Error("not understood")),
      send: () => undefined,
    });
    await browser.channel.send("hello");
    for (const piece of browser.pieces) {
      server.take(piece);
    }
    await settled();
    expect(errors).toEqual([new Error("not understood")]);
  });
});
