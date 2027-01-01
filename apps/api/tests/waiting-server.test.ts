import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  WAITING_FONT_PATHS,
  WAITING_LOGO_PATH,
  WAITING_NOW_PATH,
  WAITING_STATE_UNKNOWN,
  WAITING_UPDATE_HEADER,
  type WaitingState,
  waitingPageAssetUrls,
} from "@ekklesia/shell/waiting-page";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  DASHBOARD_HOST_ROBOTO_LATIN_EXT_PATH,
  DASHBOARD_HOST_ROBOTO_LATIN_PATH,
} from "../src/dashboard-host-routes.js";
import { NO_LOOK, type WaitingLookFile } from "../src/waiting-look.js";
import { createWaitingServer, readBounded, watchWaitingState } from "../src/waiting-server.js";

const PAGE = { headers: { Accept: "text/html,application/xhtml+xml,*/*;q=0.8" } };
const fonts = { robotoLatin: Buffer.from("latin"), robotoLatinExt: Buffer.from("ext") };
const running: Server[] = [];
let script = "";

beforeAll(async () => {
  script = await readFile(new URL(waitingPageAssetUrls.script), "utf8");
});

async function serve(look: WaitingLookFile = NO_LOOK, state: WaitingState = { name: "stuck" }) {
  const server = createWaitingServer({
    fonts,
    look: Promise.resolve(look),
    script,
    state: async () => state,
  });
  running.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    get: (address: string, init: RequestInit = {}) =>
      fetch(`http://127.0.0.1:${port}${address}`, { redirect: "manual", ...init }),
  };
}

afterEach(async () => {
  for (const server of running.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

describe("the waiting page's server", () => {
  it.each([
    "/",
    "/settings/system",
    "/signage",
    "/display/setup",
    "/?token=abc",
    "/no/such/page",
  ])("answers a browser that asks for %s with the page, and 503", async (address) => {
    const { get } = await serve();
    const response = await get(address, PAGE);
    expect(response.status).toBe(503);
    expect(response.headers.get("content-type")).toBe("text/html; charset=UTF-8");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("retry-after")).toBe("5");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(await response.text()).toContain("<h1>The server needs help</h1>");
  });

  it.each([
    ["GET", "/api/v1/installation/presentation"],
    ["GET", "/api/v1/health/ready"],
    ["GET", "/api/auth/get-session"],
    ["POST", "/api/auth/sign-in/email"],
    ["PATCH", "/api/v1/account/preferences"],
    ["DELETE", "/api/v1/devices/1"],
    ["OPTIONS", "/api/v1/devices"],
    ["GET", "/api"],
    ["GET", "/assets/ekklesia-dashboard/app.js"],
    ["GET", "/assets/ekklesia-display/app.js"],
    ["POST", "/"],
  ])("turns away %s %s with the same few words, whatever it accepts", async (method, address) => {
    const { get } = await serve();
    const response = await get(address, { ...PAGE, method });
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("5");
    // The Dashboard tells the API's own failures by their JSON (`server-presence.ts`).
    expect(response.headers.get("content-type")).toBe("text/plain; charset=UTF-8");
    expect(await response.text()).toBe("The server is away for a moment. Try again.\n");
  });

  it("tells an open Dashboard an update, which takes minutes, from a restart", async () => {
    for (const [state, updating] of [
      [{ name: "restarting", readyAt: null }, null],
      [{ name: "updating", readyAt: null, stage: "backup" }, "1"],
      [{ name: "undoing", stage: "checking" }, "1"],
      [{ name: "stuck" }, "1"],
    ] as const) {
      const { get } = await serve(NO_LOOK, state);
      const response = await get("/api/v1/principal");
      expect(response.headers.get(WAITING_UPDATE_HEADER), state.name).toBe(updating);
    }
  });

  it("gives a program that asks for no page none", async () => {
    const { get } = await serve();
    const response = await get("/", { headers: { Accept: "*/*" } });
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("The server is away for a moment. Try again.\n");
  });

  it("answers HEAD without a body, and a save without reading it", async () => {
    const { get } = await serve();
    const head = await get("/", { ...PAGE, method: "HEAD" });
    expect([head.status, await head.text()]).toEqual([503, ""]);
    const saved = await get("/api/v1/module/x", { body: "x".repeat(200_000), method: "PUT" }).catch(
      () => undefined,
    );
    // Turned away, or cut off after it was: a proxy passes on either as a failure.
    expect([undefined, 503]).toContain(saved?.status);
  });

  it("lets the page run its own script and style, and nothing else", async () => {
    const { get } = await serve();
    const policy = (await get("/", PAGE)).headers.get("content-security-policy") ?? "";
    expect(policy).toMatch(
      /^default-src 'none'; script-src 'sha256-[\w+/=]+'; style-src 'sha256-/u,
    );
    expect(policy).not.toMatch(/unsafe|https?:|\*|data:/u);
    expect(policy).toContain("frame-ancestors 'none'");
  });

  it("says what is done now, and marks it as its own answer", async () => {
    const { get } = await serve(NO_LOOK, { name: "undoing", stage: "checking" });
    const response = await get(WAITING_NOW_PATH);
    expect(response.status).toBe(200);
    // For whoever has the Dashboard open: the same, with no page to read (`parseWaitingNow`).
    expect(response.headers.get("ekklesia-waiting")).toBe("undoing checking");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toMatch(/^<section class="card" [^>]*data-waiting="undoing"/u);
  });

  it("serves the logo as the API does: nothing in it may load or run", async () => {
    const logo = { bytes: Buffer.from("<svg/>"), mediaType: "image/svg+xml" } as const;
    const { get } = await serve({ logo, name: "Grace & Peace" });
    const response = await get(WAITING_LOGO_PATH);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/svg+xml");
    expect(response.headers.get("content-security-policy")).toContain("sandbox");
    expect(await (await get("/", PAGE)).text()).toContain("<span>Grace &amp; Peace</span>");
    expect((await (await serve()).get(WAITING_LOGO_PATH)).status).toBe(503);
  });

  it("serves the interface typeface at the Dashboard's own addresses", async () => {
    expect(WAITING_FONT_PATHS).toEqual({
      robotoLatin: DASHBOARD_HOST_ROBOTO_LATIN_PATH,
      robotoLatinExt: DASHBOARD_HOST_ROBOTO_LATIN_EXT_PATH,
    });
    const { get } = await serve();
    const response = await get(WAITING_FONT_PATHS.robotoLatin);
    expect([response.status, response.headers.get("content-type"), await response.text()]).toEqual([
      200,
      "font/woff2",
      "latin",
    ]);
  });

  it("goes on after a request that is no HTTP", async () => {
    const { get, port } = await serve();
    await new Promise<void>((resolve) => {
      const socket = connect(port, "127.0.0.1", () => socket.end("nonsense\r\n\r\n"));
      socket.on("close", () => resolve());
      socket.on("error", () => resolve());
      socket.resume();
    });
    expect((await get("/", PAGE)).status).toBe(503);
  });

  it("refuses to start without its script, or with one that would end early", () => {
    const options = {
      fonts,
      look: Promise.resolve(NO_LOOK),
      state: async () => WAITING_STATE_UNKNOWN,
    };
    expect(() => createWaitingServer({ ...options, script: " " })).toThrow("unavailable");
    expect(() => createWaitingServer({ ...options, script: 'a="</script>"' })).toThrow(
      "unavailable",
    );
  });
});

describe("the installer's file", () => {
  let directory = "";
  afterEach(async () => {
    await rm(directory, { force: true, recursive: true });
  });

  it("is read again once it was replaced, and says nothing when it is gone or too long", async () => {
    directory = await mkdtemp(path.join(tmpdir(), "waiting-"));
    const file = path.join(directory, "state.json");
    let now = 0;
    const read = watchWaitingState(file, () => now);
    const put = async (value: unknown): Promise<void> => {
      await writeFile(`${file}.next`, JSON.stringify(value));
      await rename(`${file}.next`, file);
      now += 1_000;
    };
    const base = { format: "ekklesia-waiting", version: 1 };
    expect(await read()).toBe(WAITING_STATE_UNKNOWN);
    await put({ ...base, state: "stuck" });
    expect(await read()).toEqual({ name: "stuck" });
    await put({ ...base, stage: "stopping", state: "undoing" });
    expect(await read()).toEqual({ name: "undoing", stage: "stopping" });
    await put({ ...base, more: "x".repeat(2_000), state: "stuck" });
    expect(await read()).toBe(WAITING_STATE_UNKNOWN);
    await rm(file);
    now += 1_000;
    expect(await read()).toBe(WAITING_STATE_UNKNOWN);
  });

  it("is never read past its limit", async () => {
    directory = await mkdtemp(path.join(tmpdir(), "waiting-"));
    const file = path.join(directory, "file");
    await writeFile(file, "12345");
    expect(await readBounded(file, 5)).toBe("12345");
    expect(await readBounded(file, 4)).toBeUndefined();
    expect(await readBounded(directory, 4)).toBeUndefined();
  });
});
