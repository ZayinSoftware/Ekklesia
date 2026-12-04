import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";

/** What a raw request answered: its status, and its body as text. */
export interface RawResponse {
  readonly status: number;
  readonly text: string;
}

/** Joins text (as UTF-8) and literal bytes into one request body, so a test writes the exact bytes. */
export function bodyBytes(...parts: readonly (string | readonly number[])[]): Buffer {
  return Buffer.concat(
    parts.map((part) => (typeof part === "string" ? Buffer.from(part, "utf8") : Buffer.from(part))),
  );
}

/**
 * Serves `fetch` on the Node server the API runs on (`@hono/node-server`), sends one request whose
 * body is exactly `body`, and closes the server. Nothing between the bytes and the route re-encodes
 * them: `node:http` writes the buffer as given.
 */
export async function sendRawBody(
  fetch: (request: Request) => Response | Promise<Response>,
  request: {
    readonly method?: string;
    readonly path: string;
    readonly headers?: Readonly<Record<string, string>>;
    readonly body: Buffer;
  },
): Promise<RawResponse> {
  let server: ReturnType<typeof serve> | undefined;
  await new Promise<void>((resolve) => {
    server = serve({ fetch, hostname: "127.0.0.1", port: 0 }, () => resolve());
  });
  const listening = server as ReturnType<typeof serve>;
  try {
    const { port } = listening.address() as AddressInfo;
    return await new Promise<RawResponse>((resolve, reject) => {
      const outgoing = httpRequest(
        {
          headers: {
            "content-length": String(request.body.length),
            "content-type": "application/json",
            ...request.headers,
          },
          host: "127.0.0.1",
          method: request.method ?? "POST",
          path: request.path,
          port,
        },
        (incoming) => {
          let text = "";
          incoming.setEncoding("utf8");
          incoming.on("data", (chunk: string) => {
            text += chunk;
          });
          incoming.on("end", () => resolve({ status: incoming.statusCode ?? 0, text }));
        },
      );
      outgoing.on("error", reject);
      outgoing.end(request.body);
    });
  } finally {
    await new Promise<void>((resolve) => listening.close(() => resolve()));
  }
}
