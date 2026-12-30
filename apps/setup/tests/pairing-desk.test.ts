import { startPairing } from "@ekklesia/setup-link";
import { describe, expect, it } from "vitest";
import { CODE_LIFETIME_MS, CODE_TRIES, PairingDesk, type PairingTry } from "../src/index.js";

const CODE = "R3HNV6EC";

async function begin(desk: PairingDesk, secret: string, kind: "code" | "return" = "code") {
  const browser = await startPairing(kind, secret);
  const started = await desk.start(browser.start);
  return typeof started === "string" ? started : { browser, started };
}

function complete(begun: Awaited<ReturnType<typeof begin>>): string | undefined {
  if (typeof begun === "string") {
    return begun;
  }
  const { answer } = begun.started.answer as { answer: string };
  const finished = begun.browser.finish(answer);
  if (!finished) {
    begun.started.abandon();
    return undefined;
  }
  expect(begun.started.finish(finished.message)).toBe(finished.sessionKey);
  return "paired";
}

const tryWith = async (desk: PairingDesk, code: string) => complete(await begin(desk, code));

describe("who may pair", () => {
  it("lets the code in, as often as it takes until a browser has kept its key", async () => {
    const desk = await PairingDesk.open({ code: CODE });
    for (let time = 0; time < CODE_TRIES + 2; time += 1) {
      expect(await tryWith(desk, CODE)).toBe("paired");
    }
    expect(desk.codeWorks).toBe(true);
  });

  it("stops after five wrong tries, also for the right code", async () => {
    const desk = await PairingDesk.open({ code: CODE });
    for (let time = 0; time < CODE_TRIES; time += 1) {
      expect(desk.codeWorks).toBe(true);
      expect(await tryWith(desk, "AAAAAAAA")).toBeUndefined();
    }
    expect(desk.codeWorks).toBe(false);
    expect(await tryWith(desk, CODE)).toBe("ended");
  });

  it("counts a try when it starts, so leaving early gains nothing", async () => {
    const desk = await PairingDesk.open({ code: CODE, tries: 1 });
    const begun = await begin(desk, "AAAAAAAA");
    expect(desk.codeWorks).toBe(false);
    (begun as { started: PairingTry }).started.abandon();
    expect(await tryWith(desk, CODE)).toBe("ended");
  });

  it("counts a try whose second message is forged", async () => {
    const desk = await PairingDesk.open({ code: CODE, tries: 1 });
    const { started } = (await begin(desk, CODE)) as { started: PairingTry };
    expect(() => started.finish({ finish: "AAAA" })).toThrow();
    expect(desk.codeWorks).toBe(false);
  });

  it("counts a try whose first message is not one", async () => {
    const desk = await PairingDesk.open({ code: CODE, tries: 1 });
    await expect(desk.start({ start: "AAAA", v: 1, with: "code" })).rejects.toThrow();
    expect(await tryWith(desk, CODE)).toBe("ended");
  });

  it("takes one try at a time, also when they arrive together", async () => {
    const desk = await PairingDesk.open({ code: CODE });
    const { start } = await startPairing("code", CODE);
    const together = await Promise.all([desk.start(start), desk.start(start), desk.start(start)]);
    expect(together.filter((outcome) => outcome === "busy")).toHaveLength(2);
    const first = together.find((outcome) => typeof outcome !== "string") as PairingTry;
    first.abandon();
    first.abandon();
    expect(await tryWith(desk, CODE)).toBe("paired");
  });

  it("does not finish a try that was given up", async () => {
    const desk = await PairingDesk.open({ code: CODE });
    const { browser, started } = (await begin(desk, CODE)) as Exclude<
      Awaited<ReturnType<typeof begin>>,
      string
    >;
    const finished = browser.finish((started.answer as { answer: string }).answer);
    started.abandon();
    expect(() => started.finish(finished?.message ?? { finish: "" })).toThrow();
  });

  it("stops after 60 minutes", async () => {
    let now = 5000;
    const desk = await PairingDesk.open({ code: CODE, now: () => now });
    now += CODE_LIFETIME_MS - 1;
    expect(await tryWith(desk, CODE)).toBe("paired");
    now += 1;
    expect(desk.codeWorks).toBe(false);
    expect(await tryWith(desk, CODE)).toBe("ended");
  });

  it("is over for the code once a browser kept its return key, and lets that browser back", async () => {
    let now = 0;
    const desk = await PairingDesk.open({ code: CODE, now: () => now });
    const { returnKey, keep } = await desk.offerReturnKey();
    expect(complete(await begin(desk, returnKey, "return"))).toBe("ended");
    expect(keep()).toBe(true);
    expect(await tryWith(desk, CODE)).toBe("ended");
    now = CODE_LIFETIME_MS * 5;
    expect(complete(await begin(desk, returnKey, "return"))).toBe("paired");
    expect(complete(await begin(desk, CODE, "return"))).toBeUndefined();
    expect(complete(await begin(desk, returnKey, "return"))).toBe("paired");
  });

  it("lets the same browser back after a restart, and no code", async () => {
    const before = await PairingDesk.open({ code: CODE });
    const offer = await before.offerReturnKey();
    expect(offer.keep()).toBe(true);

    const after = await PairingDesk.open({ back: offer.wayBack });
    expect(after.codeWorks).toBe(false);
    expect(await tryWith(after, CODE)).toBe("ended");
    expect(complete(await begin(after, offer.returnKey, "return"))).toBe("paired");
    expect(complete(await begin(after, "A".repeat(43), "return"))).toBeUndefined();
  });

  it("gives the setup to the first of two browsers that both know the code", async () => {
    const desk = await PairingDesk.open({ code: CODE });
    const [one, two] = [await desk.offerReturnKey(), await desk.offerReturnKey()];
    expect(two.keep()).toBe(true);
    expect(one.keep()).toBe(false);
    expect(complete(await begin(desk, one.returnKey, "return"))).toBeUndefined();
    expect(complete(await begin(desk, two.returnKey, "return"))).toBe("paired");
  });
});
