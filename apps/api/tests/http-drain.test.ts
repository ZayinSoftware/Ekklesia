import http from "node:http";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { drainHttpServer } from "../src/http-drain.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0)) {
    cleanup();
  }
});

/** The real listener, answering at once, except `/slow`, which waits until it is let go. */
async function listen() {
  let letGo = (): void => undefined;
  let slowArrived = (): void => undefined;
  const held = new Promise<void>((resolve) => {
    letGo = resolve;
  });
  const arrived = new Promise<void>((resolve) => {
    slowArrived = resolve;
  });
  const server = await new Promise<http.Server>((resolve) => {
    const listening = serve(
      {
        fetch: async (request) => {
          if (new URL(request.url).pathname === "/slow") {
            slowArrived();
            await held;
          }
          return new Response("ok");
        },
        hostname: "127.0.0.1",
        port: 0,
        // Longer than the test may take: only the drain can end an idle connection here.
        serverOptions: { keepAliveTimeout: 60_000 },
      },
      () => resolve(listening as http.Server),
    );
  });
  cleanups.push(() => server.closeAllConnections());
  return { arrived, letGo: () => letGo(), port: (server.address() as AddressInfo).port, server };
}

/** One kept-alive connection, as a reverse proxy holds it. */
function proxyConnection(port: number) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  cleanups.push(() => agent.destroy());
  return (path: string) =>
    new Promise<{ readonly connection: string | undefined; readonly from: number | undefined }>(
      (resolve, reject) => {
        const request = http.get({ agent, host: "127.0.0.1", path, port }, (response) => {
          response.resume();
          response.on("end", () =>
            resolve({ connection: response.headers.connection, from: request.socket?.localPort }),
          );
        });
        request.on("error", reject);
      },
    );
}

describe("drainHttpServer", () => {
  it("ends while a page keeps asking on a connection that was busy when the drain began", async () => {
    const { arrived, letGo, port, server } = await listen();
    const ask = proxyConnection(port);
    const slow = ask("/slow");
    await arrived;

    // No time passes, so the connection isn't closed as idle between the two answers.
    vi.useFakeTimers({ toFake: ["setInterval", "setTimeout"] });
    const drained = drainHttpServer(server, 5_000);
    // The next question waits for the same connection, and is asked the moment it is free.
    const next = ask("/next");
    letGo();

    const { connection, from } = await slow;
    expect(connection).toBe("keep-alive");
    expect(from).toBeTypeOf("number");
    expect(await next).toEqual({ connection: "close", from });
    expect(await drained).toBe("drained");
    await expect(ask("/after")).rejects.toMatchObject({ code: "ECONNREFUSED" });
  });

  it("closes a connection that is left idle after its last answer", async () => {
    const { arrived, letGo, port, server } = await listen();
    const slow = proxyConnection(port)("/slow");
    await arrived;

    const drained = drainHttpServer(server, 5_000);
    letGo();

    await slow;
    expect(await drained).toBe("drained");
  });

  it("closes a request that is never answered at the deadline", async () => {
    const { arrived, port, server } = await listen();
    const slow = proxyConnection(port)("/slow").catch((error: NodeJS.ErrnoException) => error.code);
    await arrived;

    expect(await drainHttpServer(server, 50)).toBe("forced");
    expect(await slow).toBe("ECONNRESET");
  });
});
