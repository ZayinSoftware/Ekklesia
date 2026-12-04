import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { type ServerType, serve } from "@hono/node-server";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ACCOUNT_REFERENCE_NOT_PLAIN,
  type AccountReferenceResult,
  accountPaths,
  accountReferenceFromPath,
  accountReferenceFromQuery,
  decodeUriComponentExactly,
  parseExactAccountId,
  readJsonExactly,
} from "../src/account-identifiers.js";
import { createClientAddressResolver, wrapFetchWithClientAddress } from "../src/client-address.js";
import { markTransportRequestId } from "../src/request-id.js";
import { bodyBytes, sendRawBody } from "./support/raw-request.js";

const cp = (...points: number[]) => String.fromCodePoint(...points);
const hex = (value: string | undefined) =>
  value === undefined
    ? null
    : [...value].map((character) => character.codePointAt(0)?.toString(16)).join(" ");
const ASTRAL = cp(0x1f464);
/** The longest encoded form: 128 astral characters, 512 bytes, 683 characters. */
const LONGEST = Buffer.from(ASTRAL.repeat(128), "utf8").toString("base64url");

interface Answer {
  readonly code: string | null;
  readonly hex: string | null;
  readonly status: number;
  readonly value: string | null;
}

/** The Account routes as the API has them, each one definition for both forms, and a listing. */
function app(): Hono {
  const routes = new Hono();
  const answer = (result: AccountReferenceResult) =>
    result.success
      ? { code: null, hex: hex(result.data), value: result.data }
      : { code: result.code, hex: null, value: null };
  for (const suffix of ["", "/access", "/access/explain"]) {
    routes.on("GET", accountPaths(suffix), (c) => c.json(answer(accountReferenceFromPath(c))));
  }
  routes.get("/api/v1/grants", (c) => c.json(answer(accountReferenceFromQuery(c))));
  return routes;
}

async function answerOf(response: Response): Promise<Answer> {
  const text = await response.text();
  const body = response.headers.get("content-type")?.startsWith("application/json")
    ? (JSON.parse(text) as Omit<Answer, "status">)
    : { code: null, hex: null, value: null };
  return { ...body, status: response.status };
}

describe("decoding a query parameter name exactly once (ADR 0100, step 273a)", () => {
  it.each([
    ["a plain value", "abc", "abc"],
    ["an encoded slash", "a%2Fb", "a/b"],
    ["a literal percent, encoded", "a%252Fb", "a%2Fb"],
    ["a raw plus, in a path", "a+b", "a+b"],
    ["an encoded U+FFFD", "a%EF%BF%BDb", `a${cp(0xfffd)}b`],
    ["a leading U+FEFF, kept", "%EF%BB%BFa", `${cp(0xfeff)}a`],
    ["lower-case hex", "%c2%a0a", `${cp(0xa0)}a`],
  ])("decodes %s", (_label, raw, expected) => {
    expect(decodeUriComponentExactly(raw)).toBe(expected);
  });

  it("reads a plus as a space only in a query", () => {
    expect(decodeUriComponentExactly("a+b", true)).toBe("a b");
    expect(decodeUriComponentExactly("a%2Bb", true)).toBe("a+b");
  });

  it.each([
    ["an invalid UTF-8 byte", "a%FFb"],
    ["a CESU-8 surrogate", "a%ED%A0%80b"],
    ["an overlong slash", "%C0%AF"],
    ["a truncated sequence", "%E2%82"],
    ["a malformed escape", "a%G1b"],
    ["a cut-off escape", "a%2"],
    ["a raw non-ASCII character", `a${cp(0xe9)}`],
  ])("refuses %s, never substituting U+FFFD", (_label, raw) => {
    expect(decodeUriComponentExactly(raw)).toBeUndefined();
  });
});

describe("Account references through the router (ADR 0100 §8, step 273c)", () => {
  const routes = app();
  const read = async (target: string) => answerOf(await routes.request(`http://api.test${target}`));

  it("reads a plain identifier as itself, in every plain path position, as before", async () => {
    expect((await read("/api/v1/accounts/abc")).value).toBe("abc");
    expect((await read("/api/v1/accounts/u_ada-1/access")).value).toBe("u_ada-1");
    expect((await read("/api/v1/accounts/Lg/access/explain")).value).toBe("Lg");
    expect((await read(`/api/v1/accounts/${"a".repeat(128)}`)).value).toBe("a".repeat(128));
    expect((await read("/api/v1/accounts/x0123456789abcdefghijklmnopqrstuv")).value).toBe(
      "x0123456789abcdefghijklmnopqrstuv",
    );
  });

  it("reads every other identifier from the encoded namespace, in every path position", async () => {
    const encoded: readonly (readonly [string, string])[] = [
      ["Lg", "2e"],
      ["Li4", "2e 2e"],
      ["YS9i", "61 2f 62"],
      ["wqBh", "a0 61"],
      ["77u_YQ", "feff 61"],
      ["Okxn", "3a 4c 67"],
      [LONGEST, Array(128).fill("1f464").join(" ")],
    ];
    for (const [value, expected] of encoded) {
      for (const suffix of ["", "/access", "/access/explain"]) {
        const target = `/api/v1/encoded-accounts/${value}${suffix}`;
        expect((await read(target)).hex, target).toBe(expected);
      }
    }
  });

  it("keeps the plain and the encoded `Lg` apart: `Lg`, and `.`", async () => {
    expect((await read("/api/v1/accounts/Lg")).value).toBe("Lg");
    expect((await read("/api/v1/encoded-accounts/Lg")).value).toBe(".");
    expect((await read("/api/v1/encoded-accounts/TGc")).code).toBe("INVALID_REQUEST");
  });

  it("refuses anything but plain text in a plain position, never decoding it", async () => {
    // Each was an older reference: 273a and 273b read most of them; 273c names their encoded form.
    for (const older of [
      "a%2Fb",
      "%C2%A0a",
      "%EF%BB%BFa",
      ":Lg",
      "%3ALg",
      "%3aLg",
      "%61",
      "a+b",
      "a%20b",
      "a.b",
      "~",
      "%7E",
      "a%00b",
      "a%FFb",
      "a%2",
      "a".repeat(129),
      "%F0%9F%91%A4".repeat(128),
    ]) {
      for (const suffix of ["", "/access", "/access/explain"]) {
        const answer = await read(`/api/v1/accounts/${older}${suffix}`);
        expect(answer.code, `${older}${suffix}`).toBe(ACCOUNT_REFERENCE_NOT_PLAIN);
        expect(answer.value).toBeNull();
      }
    }
  });

  it("refuses an encoded value that isn't canonical, bounded, or valid", async () => {
    for (const invalid of [
      "Lh",
      "Li5",
      "Lg%3D%3D",
      "Lg==",
      "%4Cg",
      "L%67",
      "L",
      "_w",
      "7aCA",
      "AA",
      "TGc",
      "YWJj",
      `${LONGEST}A`,
      "A".repeat(684),
    ]) {
      const answer = await read(`/api/v1/encoded-accounts/${invalid}`);
      expect(answer.code, invalid).toBe("INVALID_REQUEST");
      expect(answer.value).toBeNull();
    }
  });

  it("reads a listing's Account from `userId` (plain) or `encodedUserId`, exactly one", async () => {
    expect((await read("/api/v1/grants?userId=abc")).value).toBe("abc");
    expect((await read("/api/v1/grants?userId=abc&limit=5&cursor=x")).value).toBe("abc");
    expect((await read("/api/v1/grants?limit=5&encodedUserId=Lg")).value).toBe(".");
    expect((await read("/api/v1/grants?encodedUserId=77u_YQ")).hex).toBe("feff 61");
    expect((await read(`/api/v1/grants?encodedUserId=${LONGEST}`)).value).toBe(ASTRAL.repeat(128));
    for (const refused of [
      "",
      "?limit=5",
      "?userId=abc&encodedUserId=Lg",
      "?encodedUserId=Lg&userId=abc",
      "?userId=abc&userId=abc",
      "?userId=abc&userId=def",
      "?encodedUserId=Lg&encodedUserId=Lg",
      "?user%49d=abc",
      "?userI%64=abc",
      "?encoded%55serId=Lg",
      "?userId=abc&user%49d=def",
      "?userId",
      "?userId=",
      "?encodedUserId=",
      "?encodedUserId=TGc",
      "?encodedUserId=Lh",
      "?encodedUserId=Lg%3D%3D",
      "?encodedUserId=77u%2FYQ",
      `?encodedUserId=${"A".repeat(684)}`,
      "?userId=abc&%FF=1",
    ]) {
      const answer = await read(`/api/v1/grants${refused}`);
      expect(answer.code, refused).toBe("INVALID_REQUEST");
    }
    for (const older of ["a%2Fb", "%C2%A0a", "a+b", "a%2Bb", "a%FFb", "a%EF%BF%BDb", ".", "~"]) {
      const answer = await read(`/api/v1/grants?userId=${older}`);
      expect(answer.code, older).toBe(ACCOUNT_REFERENCE_NOT_PLAIN);
    }
  });

  it("refuses a lone surrogate and U+0000 in a body, before any query, and keeps everything valid", () => {
    expect(parseExactAccountId(`a${String.fromCharCode(0xd800)}b`)).toEqual({ success: false });
    expect(parseExactAccountId(`a${String.fromCharCode(0)}b`)).toEqual({ success: false });
    expect(parseExactAccountId("")).toEqual({ success: false });
    expect(parseExactAccountId(`${cp(0xa0)}a`)).toEqual({ data: `${cp(0xa0)}a`, success: true });
    expect(parseExactAccountId("a")).toEqual({ data: "a", success: true });
  });
});

describe("Account references through the API's Node server, from the raw target (ADR 0100 §8)", () => {
  let server: ServerType;
  let port: number;

  beforeAll(async () => {
    const routes = app();
    await new Promise<void>((resolve) => {
      server = serve({ fetch: routes.fetch, hostname: "127.0.0.1", port: 0 }, () => resolve());
    });
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  /** A raw request target, sent as written: no client-side normalization. */
  const raw = (target: string) =>
    new Promise<Answer>((resolve, reject) => {
      const outgoing = httpRequest(
        { host: "127.0.0.1", method: "GET", path: target, port },
        (incoming) => {
          let body = "";
          incoming.setEncoding("utf8");
          incoming.on("data", (chunk: string) => {
            body += chunk;
          });
          incoming.on("end", () => {
            const json = incoming.headers["content-type"]?.startsWith("application/json");
            resolve({
              ...(json ? JSON.parse(body) : { code: null, hex: null, value: null }),
              status: incoming.statusCode ?? 0,
            });
          });
        },
      );
      outgoing.on("error", reject);
      outgoing.end();
    });

  it("reads plain and encoded references over the wire exactly as in-process", async () => {
    expect((await raw("/api/v1/accounts/abc")).value).toBe("abc");
    expect((await raw("/api/v1/accounts/Lg")).value).toBe("Lg");
    expect((await raw("/api/v1/encoded-accounts/Lg")).value).toBe(".");
    expect((await raw("/api/v1/encoded-accounts/Li4/access")).value).toBe("..");
    expect((await raw("/api/v1/encoded-accounts/77u_YQ/access/explain")).hex).toBe("feff 61");
    expect((await raw("/api/v1/encoded-accounts/Okxn")).value).toBe(":Lg");
    expect((await raw(`/api/v1/encoded-accounts/${LONGEST}`)).value).toBe(ASTRAL.repeat(128));
    expect((await raw("/api/v1/grants?encodedUserId=YS9i")).value).toBe("a/b");
    expect((await raw("/api/v1/grants?userId=abc&limit=2")).value).toBe("abc");
  });

  it("never lets a dot segment, a backslash, or an escape reach another Account", async () => {
    // Node's adapter resolves these before routing: `/api/v1/accounts/./x` would otherwise reach
    // `x`, and `/api/v1/accounts/a/..` the listing's prefix.
    for (const target of [
      "/api/v1/accounts/./x",
      "/api/v1/accounts/%2E/x",
      "/api/v1/accounts/.",
      "/api/v1/accounts/..",
      "/api/v1/accounts/x/./access",
      "/api/v1/accounts/y/../x",
      "/api/v1/accounts/x/access/../access",
      "/api/v1/./accounts/x",
      "/api/v1/accounts/a\\b",
      "/api/v1/encoded-accounts/./Lg",
      "/api/v1/encoded-accounts/Lg/./access",
      "/api/v1/accounts/%2e%2e/accounts/x",
    ]) {
      const answer = await raw(target);
      expect(answer.value, target).toBeNull();
      // Refused by the reader, or matched by no route at all.
      expect(answer.code !== null || answer.status === 404, target).toBe(true);
    }
  });

  it("refuses an escaped literal segment the router would decode, and a target that isn't origin-form", async () => {
    for (const target of [
      "/api/v1/%61ccounts/x",
      "/api/v1/accounts/x/%61ccess",
      "/api/v1/accounts/x/access/%65xplain",
      "/api/%76%31/accounts/x",
      "/api/v1/encoded-%61ccounts/Lg",
      "/api/v1/grants?userId=abc&%75serId=def",
      "http://127.0.0.1/api/v1/accounts/x",
      "/api/v1/accounts/x?",
      "/api/v1/grants?userId=a'b",
    ]) {
      const answer = await raw(target);
      expect(answer.value, target).toBeNull();
      expect(answer.code !== null || answer.status === 404, target).toBe(true);
    }
  });

  it("refuses every older non-plain reference over the wire, unread", async () => {
    for (const target of [
      "/api/v1/accounts/a%2Fb",
      "/api/v1/accounts/%EF%BB%BFa",
      "/api/v1/accounts/%C2%A0a/access",
      "/api/v1/accounts/%3ALg",
      "/api/v1/accounts/:Lg",
      "/api/v1/accounts/%7E",
      "/api/v1/accounts/a%FFb",
      "/api/v1/grants?userId=a%FFb",
      "/api/v1/grants?userId=a%EF%BF%BDb",
      "/api/v1/grants?userId=a+b",
    ]) {
      const answer = await raw(target);
      expect(answer.code, target).toBe(ACCOUNT_REFERENCE_NOT_PLAIN);
    }
    expect((await raw(`/api/v1/encoded-accounts/${"A".repeat(684)}`)).code).toBe("INVALID_REQUEST");
  });

  it("answers a trailing slash, an empty segment, or a doubled slash with no Account", async () => {
    for (const target of [
      "/api/v1/accounts/x/",
      "/api/v1/accounts//x",
      "//api/v1/accounts/x",
      "/api/v1/accounts/",
      "/api/v1/encoded-accounts/",
      "/api/v1/encoded-accounts/Lg/",
    ]) {
      const answer = await raw(target);
      expect(answer.value, target).toBeNull();
      expect(answer.code !== null || answer.status === 404, target).toBe(true);
    }
  });
});

describe("Account references through the API's own transport (ADR 0100 §8)", () => {
  let server: ServerType;
  let port: number;

  beforeAll(async () => {
    const routes = app();
    const fetch = wrapFetchWithClientAddress(
      routes.fetch,
      createClientAddressResolver({ mode: "direct" }),
    );
    await new Promise<void>((resolve) => {
      server = serve({ fetch, hostname: "127.0.0.1", port: 0 }, () => resolve());
    });
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const raw = (target: string) =>
    new Promise<Answer>((resolve, reject) => {
      const outgoing = httpRequest(
        { host: "127.0.0.1", method: "GET", path: target, port },
        (incoming) => {
          let body = "";
          incoming.setEncoding("utf8");
          incoming.on("data", (chunk: string) => {
            body += chunk;
          });
          incoming.on("end", () => {
            const json = incoming.headers["content-type"]?.startsWith("application/json");
            resolve({
              ...(json ? JSON.parse(body) : { code: null, hex: null, value: null }),
              status: incoming.statusCode ?? 0,
            });
          });
        },
      );
      outgoing.on("error", reject);
      outgoing.end();
    });

  it("reads the raw target behind the client-address wrapper, as the API serves it", async () => {
    expect((await raw("/api/v1/accounts/abc")).value).toBe("abc");
    expect((await raw("/api/v1/encoded-accounts/Lg")).value).toBe(".");
    expect((await raw("/api/v1/grants?encodedUserId=wqBh")).hex).toBe("a0 61");
    for (const target of [
      "/api/v1/accounts/./x",
      "/api/v1/accounts/%2E/x",
      "/api/v1/accounts/y/../x",
      "/api/v1/accounts/a\\b",
      "/api/v1/%61ccounts/x",
      "/api/v1/accounts/%C2%A0a",
    ]) {
      const answer = await raw(target);
      expect(answer.value, target).toBeNull();
      expect(answer.code !== null || answer.status === 404, target).toBe(true);
    }
  });

  it("refuses a transport request that carries no raw target, never reading the parsed URL", async () => {
    const routes = app();
    // Marked as the transport's, but dispatched with no Node request: nothing says what was sent.
    const marked = markTransportRequestId(new Request("http://api.test/api/v1/accounts/abc"));
    const answer = await answerOf(await routes.fetch(marked));
    expect(answer.value).toBeNull();
    expect(answer.code).toBe("INVALID_REQUEST");
    // And a Node request whose target is missing.
    const wrapped = wrapFetchWithClientAddress(
      routes.fetch,
      createClientAddressResolver({ mode: "direct" }),
    );
    const env = { incoming: { socket: { remoteAddress: "127.0.0.1" } } } as unknown as Parameters<
      typeof wrapped
    >[1];
    const missing = await answerOf(
      await wrapped(new Request("http://api.test/api/v1/accounts/abc"), env),
    );
    expect(missing.value).toBeNull();
    expect(missing.code).toBe("INVALID_REQUEST");
  });
});

describe("a JSON body, read from its own bytes (ADR 0100, step 273a)", () => {
  /** Answers what `readJsonExactly` read, or `refused`. `readFirst` reads the body as text before. */
  function bodyApp(readFirst = false): Hono {
    const routes = new Hono();
    routes.post("/", async (c) => {
      if (readFirst) await c.req.text();
      try {
        return c.json({ body: await readJsonExactly(c) });
      } catch {
        return c.json({ refused: true });
      }
    });
    return routes;
  }

  it("reads a body once, from its bytes, and refuses one already read as text", async () => {
    const body = bodyBytes('{"id":"caf', [0xc3, 0xa9], '"}');
    expect(JSON.parse((await sendRawBody(bodyApp().fetch, { body, path: "/" })).text)).toEqual({
      body: { id: "café" },
    });
    // Text already decoded with replacement can't give the bytes back, so it is never trusted.
    expect(JSON.parse((await sendRawBody(bodyApp(true).fetch, { body, path: "/" })).text)).toEqual({
      refused: true,
    });
  });

  it("keeps a byte-order mark that isn't the body's first character", async () => {
    const response = await sendRawBody(bodyApp().fetch, {
      body: bodyBytes('{"id":"', [0xef, 0xbb, 0xbf], 'a"}'),
      path: "/",
    });
    expect(JSON.parse(response.text)).toEqual({ body: { id: `${cp(0xfeff)}a` } });
  });
});
