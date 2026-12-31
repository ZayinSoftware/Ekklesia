import { describe, expect, it } from "vitest";
import {
  NO_LOOK,
  parseWaitingLook,
  serializeWaitingLook,
  takeWaitingLook,
  WAITING_LOOK_MAX_BYTES,
} from "../src/waiting-look.js";

const svg = (body = '<circle cx="5" cy="5" r="4" fill="#000"/>'): Buffer =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${body}</svg>`);
const logo = { bytes: svg(), mediaType: "image/svg+xml" } as const;
const name = "Église de la Grâce";

describe("the copy of the church's look", () => {
  it("comes back as it was", () => {
    const line = serializeWaitingLook({ logo, name });
    expect(line).not.toContain("\n");
    expect(parseWaitingLook(line)).toEqual({ logo, name });
    expect(parseWaitingLook(serializeWaitingLook(NO_LOOK))).toEqual(NO_LOOK);
  });

  it("holds the largest logo there may be", () => {
    const bytes = Buffer.alloc(256 * 1024);
    expect(
      Buffer.byteLength(
        serializeWaitingLook({ logo: { bytes, mediaType: "image/png" }, name: "😀".repeat(120) }),
      ),
    ).toBeLessThanOrEqual(WAITING_LOOK_MAX_BYTES);
  });

  it("leaves out a name or a logo that doesn't pass its check, and keeps the other", () => {
    const changed = (change: Record<string, unknown>): string =>
      JSON.stringify({ ...JSON.parse(serializeWaitingLook({ logo, name })), ...change });
    expect(parseWaitingLook(changed({ name: "two\nlines" }))).toEqual({ logo, name: null });
    expect(parseWaitingLook(changed({ name: 7 }))).toEqual({ logo, name: null });
    for (const other of [
      7,
      {},
      { data: 7, mediaType: "image/png" },
      { data: logo.bytes.toString("base64"), mediaType: "text/html" },
      { data: logo.bytes.toString("base64"), mediaType: "image/png" },
      { data: svg("<script>alert(1)</script>").toString("base64"), mediaType: "image/svg+xml" },
    ]) {
      expect(parseWaitingLook(changed({ logo: other }))).toEqual({ logo: null, name });
    }
  });

  it("is nothing when it is something else", () => {
    for (const text of ["", "{", "null", "[]", '{"format":"other","version":1,"name":"x"}']) {
      expect(parseWaitingLook(text)).toBe(NO_LOOK);
    }
  });

  it("is taken from what the API tells every visitor", async () => {
    const digest = "a".repeat(64);
    const asked: string[] = [];
    const send = (async (address: URL) => {
      asked.push(address.pathname);
      return address.pathname.endsWith("/presentation")
        ? Response.json({
            logo: { mediaType: logo.mediaType, url: `/api/v1/installation/logo/${digest}` },
            name,
            sidebar: "both",
          })
        : new Response(new Uint8Array(logo.bytes));
    }) as unknown as typeof fetch;
    expect(await takeWaitingLook("http://127.0.0.1:3000", send)).toEqual({ logo, name });
    expect(asked).toEqual([
      "/api/v1/installation/presentation",
      `/api/v1/installation/logo/${digest}`,
    ]);
  });

  it("asks nobody else for a logo, and fails when the API doesn't answer", async () => {
    const answer =
      (response: () => Response): typeof fetch =>
      async () =>
        response();
    const elsewhere = answer(() =>
      Response.json({ logo: { mediaType: "image/png", url: "https://example.org/x.png" }, name }),
    );
    expect(await takeWaitingLook("http://127.0.0.1:3000", elsewhere)).toEqual({ logo: null, name });
    const away = answer(() => new Response("", { status: 503 }));
    await expect(takeWaitingLook("http://127.0.0.1:3000", away)).rejects.toThrow("did not say");
  });
});
