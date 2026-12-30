import { beforeAll, describe, expect, it } from "vitest";
import {
  answerPairing,
  createPairingRecord,
  createReturnKey,
  isReturnKey,
  type PairingAnswer,
  type PairingRecord,
  readPairingAnswer,
  readPairingFinish,
  readPairingStart,
  readWayBack,
  recordOf,
  startPairing,
  wayBackOf,
} from "../src/index.js";

const CODE = "R3HNV6EC";
let record: PairingRecord;

beforeAll(async () => {
  record = await createPairingRecord("code", CODE);
});

/** A whole exchange, each message through the text it travels as. */
async function exchange(server: PairingRecord, secret: string, kind = server.kind) {
  const browser = await startPairing(kind, secret);
  const start = readPairingStart(JSON.stringify(browser.start));
  if (!start) {
    throw new Error("The first message was not read.");
  }
  const answered = await answerPairing(server, start);
  const answer = readPairingAnswer(JSON.stringify(answered.answer)) as PairingAnswer & {
    answer: string;
  };
  const finished = browser.finish(answer.answer);
  if (!finished) {
    return undefined;
  }
  const finish = readPairingFinish(JSON.stringify(finished.message));
  if (!finish) {
    throw new Error("The second message was not read.");
  }
  return { browser: finished.sessionKey, server: answered.finish(finish) };
}

describe("pairing", () => {
  it("gives both sides the same new key when they know the same code", async () => {
    const first = await exchange(record, CODE);
    const second = await exchange(record, CODE);
    expect(first?.browser).toBe(first?.server);
    expect(second?.browser).toBe(second?.server);
    expect(first?.browser).not.toBe(second?.browser);
  });

  it("stops the browser before it sends anything more when the code is another one", async () => {
    expect(await exchange(record, "R3HNV6ED")).toBeUndefined();
  });

  it("stops the browser at a server that does not know the code", async () => {
    expect(await exchange(await createPairingRecord("code", "AAAAAAAA"), CODE)).toBeUndefined();
  });

  it("does not take the code for a return key, or a return key for the code", async () => {
    expect(await exchange({ ...record, kind: "return" }, CODE)).toBeUndefined();
  });

  it("refuses a browser that did not prove it", async () => {
    const browser = await startPairing("code", CODE);
    const answered = await answerPairing(record, browser.start);
    const other = await startPairing("code", CODE);
    const answer = (await answerPairing(record, other.start)).answer as { answer: string };
    const stolen = other.finish(answer.answer);
    expect(stolen).toBeDefined();
    expect(() => answered.finish(stolen?.message ?? { finish: "" })).toThrow();
    expect(() => answered.finish({ finish: "AAAA" })).toThrow();
  });

  it("never sends the code, or keeps it in the server's record", async () => {
    const browser = await startPairing("code", CODE);
    const answered = await answerPairing(record, browser.start);
    expect(JSON.stringify([browser.start, answered.answer, record])).not.toContain(CODE);
  });

  it("pairs with a return key as well, which is 256 random bits", async () => {
    const key = createReturnKey();
    expect(isReturnKey(key)).toBe(true);
    expect(createReturnKey()).not.toBe(key);
    const kept = await createPairingRecord("return", key);
    const keys = await exchange(kept, key);
    expect(keys?.browser).toBe(keys?.server);
    expect(await exchange(kept, createReturnKey())).toBeUndefined();
  });

  it("pairs with a return key after a restart, by what was kept of it", async () => {
    const key = createReturnKey();
    const text = JSON.stringify(wayBackOf(await createPairingRecord("return", key)));
    expect(text).not.toContain(key);
    const back = readWayBack(JSON.parse(text));
    const kept = recordOf(back as NonNullable<typeof back>);
    const again = await exchange(kept, key);
    expect(again?.browser).toBe(again?.server);
    expect(await exchange(kept, createReturnKey())).toBeUndefined();
  });
});

describe("the handshake's messages, from anyone", () => {
  it("reads only what the other side can have sent", () => {
    expect(readPairingStart('{"v":1,"with":"code","start":"AAAA"}')).toEqual({
      start: "AAAA",
      v: 1,
      with: "code",
    });
    expect(readPairingAnswer('{"refused":"busy","more":1}')).toEqual({ refused: "busy" });
    for (const text of [
      "",
      "null",
      "[]",
      "{",
      '"code"',
      '{"v":2,"with":"code","start":"AAAA"}',
      '{"v":1,"with":"root","start":"AAAA"}',
      '{"v":1,"with":"code"}',
      '{"v":1,"with":"code","start":""}',
      '{"v":1,"with":"code","start":"a b"}',
      '{"v":1,"with":"code","start":["AAAA"]}',
      `{"v":1,"with":"code","start":"${"A".repeat(5000)}"}`,
    ]) {
      expect(readPairingStart(text), text).toBeUndefined();
      expect(readPairingAnswer(text), text).toBeUndefined();
      expect(readPairingFinish(text), text).toBeUndefined();
    }
    expect(readPairingAnswer('{"refused":"because"}')).toBeUndefined();
  });
});
