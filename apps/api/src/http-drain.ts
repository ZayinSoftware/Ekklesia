import type { ServerResponse } from "node:http";
import type { ServerType } from "@hono/node-server";

/** How often a draining server closes the connections that wait for a next request. */
const IDLE_CONNECTION_SWEEP_MS = 100;

/** `ServerType` is a union that also covers HTTP/2 servers, which do not expose these two methods.
 * `serve()` here always creates a plain `http.Server`, which does; narrowing with a real capability
 * check keeps that honest instead of asserting a cast. */
interface ConnectionClosingServer {
  closeAllConnections(): void;
  closeIdleConnections(): void;
}

function supportsConnectionClosing(
  server: ServerType,
): server is ServerType & ConnectionClosingServer {
  const candidate = server as Partial<ConnectionClosingServer>;
  return (
    typeof candidate.closeIdleConnections === "function" &&
    typeof candidate.closeAllConnections === "function"
  );
}

/** Answers the request, and ends its connection instead of keeping it for a next one. */
function endConnectionWithResponse(_request: unknown, response: ServerResponse): void {
  response.setHeader("Connection", "close");
}

/**
 * Stops accepting new connections, then waits up to `timeoutMs` for existing HTTP work to finish.
 *
 * `server.close()` closes only the connections that are idle at that moment. One that is answering a
 * request then stays open for the next, and a reverse proxy reuses it: a single open page that asks
 * again every second would hold every shutdown until the deadline. So a draining server keeps no
 * connection: a request that still arrives on one is answered and ends it, and one left idle is closed.
 *
 * At the deadline it closes idle and then still-active connections using Node's own supported
 * public `Server` APIs (`closeIdleConnections`/`closeAllConnections`, both called only after
 * `server.close()`), and stops waiting for the close callback. No private socket or server field is
 * touched.
 *
 * Force-closing a connection ends the transport. It does **not** prove that arbitrary in-process
 * handler JavaScript was canceled — a handler promise may still be running and may still settle.
 * What is guaranteed is that shutdown no longer waits for it, and that the pool closes afterwards,
 * so its late database work fails.
 */
export async function drainHttpServer(
  server: ServerType,
  timeoutMs: number,
): Promise<"drained" | "forced"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sweep: ReturnType<typeof setInterval> | undefined;
  if (supportsConnectionClosing(server)) {
    server.prependListener("request", endConnectionWithResponse);
    sweep = setInterval(() => server.closeIdleConnections(), IDLE_CONNECTION_SWEEP_MS);
  }
  const closed = new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
  try {
    const outcome = await Promise.race([
      closed.then(() => "drained" as const),
      new Promise<"forced">((resolve) => {
        timer = setTimeout(() => resolve("forced"), timeoutMs);
      }),
    ]);
    if (outcome === "drained") {
      return "drained";
    }
    if (supportsConnectionClosing(server)) {
      server.closeIdleConnections();
      server.closeAllConnections();
    }
    return "forced";
  } finally {
    clearTimeout(timer);
    clearInterval(sweep);
    // The close callback may still fire later; nothing awaits it, and it carries no rejection.
  }
}
