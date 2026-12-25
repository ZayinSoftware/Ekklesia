import { describe, expect, it } from "vitest";
import { browserOffer, serverAnswer } from "../src/index.js";

const PASSWORD = "aB3+/dEfGhIjKlMnOpQrStUv";
const OFFER = `v=0\r\na=ice-ufrag:abcd\r\na=ice-pwd:${PASSWORD}\r\na=mid:0\r\n`;

describe("the transport without signalling", () => {
  it("gives both sides the same credentials from the browser's own", () => {
    const answer = serverAnswer(OFFER, { address: "192.168.1.20", port: 8443 });
    const own = /a=ice-ufrag:(\S+)/.exec(answer)?.[1] ?? "";
    expect(answer).toContain(`a=ice-pwd:${own}\r\n`);
    expect(answer).toContain("a=candidate:1 1 UDP 1 192.168.1.20 8443 typ host\r\n");
    const offer = browserOffer(own, "abcd");
    expect(offer?.credential).toBe(own);
    expect(offer?.sdp).toContain(`a=ice-pwd:${PASSWORD}\r\n`);
    expect(offer?.sdp).toContain("a=ice-ufrag:abcd\r\n");
  });

  it("uses only the characters ICE allows", () => {
    const own = /a=ice-ufrag:(\S+)/.exec(
      serverAnswer(OFFER, { address: "192.168.1.20", port: 8443 }),
    )?.[1];
    expect(own).toMatch(/^[A-Za-z0-9+/]{22,256}$/);
  });

  it("ignores a packet that is not from a setup page, and never copies one's line breaks", () => {
    for (const [own, theirs] of [
      ["", "abcd"],
      [PASSWORD, "abcd"],
      ["ekklesiasetup1/short", "abcd"],
      [`ekklesiasetup1/${PASSWORD}\r\na=ice-lite`, "abcd"],
      [`ekklesiasetup1/${"A".repeat(300)}`, "abcd"],
      [`ekklesiasetup1/${PASSWORD}`, ""],
      [`ekklesiasetup1/${PASSWORD}`, "abcd\r\na=candidate:1"],
      [`ekklesiasetup1/${PASSWORD}`, "A".repeat(300)],
    ] as const) {
      expect(browserOffer(own, theirs)).toBeUndefined();
    }
  });

  it("refuses an offer without a usable password", () => {
    expect(() => serverAnswer("v=0\r\n", { address: "192.168.1.20", port: 8443 })).toThrow();
  });
});
