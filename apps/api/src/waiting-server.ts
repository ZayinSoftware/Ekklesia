import { createHash } from "node:crypto";
import { type FileHandle, open } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  parseWaitingState,
  WAITING_FONT_PATHS,
  WAITING_LOGO_PATH,
  WAITING_NOW_HEADER,
  WAITING_NOW_PATH,
  WAITING_STATE_MAX_BYTES,
  WAITING_STATE_UNKNOWN,
  WAITING_STYLESHEET,
  WAITING_UPDATE_HEADER,
  type WaitingState,
  waitingCard,
  waitingNow,
  waitingPage,
} from "@ekklesia/shell/waiting-page";
import { INSTALLATION_LOGO_CONTENT_SECURITY_POLICY } from "./installation-paths.js";
import type { WaitingLookFile } from "./waiting-look.js";

/**
 * What answers at the church's address while the API can't (ADR 0152 §9): one small server with no
 * database, no secret and nothing it can write. It holds the API's name and address in turn with the API,
 * so every proxy and tunnel reaches it without knowing.
 *
 * - **A page** is answered with the waiting page, and `503`. With that status a display goes on with its
 *   stored page (ADR 0043), and nothing between here and a browser takes the page for the church's own.
 * - **Everything else**, `/api` first of all, is answered with `503`, *try again*, and the same few words.
 *   Never `401`, `403` or `404`, which would sign people out or make a screen ask to be paired; and never
 *   JSON, by which the Dashboard tells the API's own failures from a server that is away.
 * - What the page itself needs is answered with `200`: what stands on it now, the logo, and the typeface.
 */
export interface WaitingFonts {
  readonly robotoLatin: Uint8Array;
  readonly robotoLatinExt: Uint8Array;
}

export interface WaitingServerOptions {
  /** Resolves once the copy of the church's look was read and checked. */
  readonly look: Promise<WaitingLookFile>;
  readonly state: () => Promise<WaitingState>;
  /** The built script of the page. */
  readonly script: string;
  readonly fonts: WaitingFonts;
  readonly now?: () => number;
}

/** How soon a program that was turned away may ask again. */
const RETRY_AFTER_SECONDS = "5";
const AWAY = "The server is away for a moment. Try again.\n";
const PAGE_TYPE = "text/html; charset=UTF-8";

const SECURITY_HEADERS = Object.freeze({
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
});

function sourceHash(text: string): string {
  return `'sha256-${createHash("sha256").update(text).digest("base64")}'`;
}

/** Only the page's own style and script run, by their digests, and only this server is asked anything. */
function pagePolicy(script: string): string {
  return [
    "default-src 'none'",
    `script-src ${sourceHash(script)}`,
    `style-src ${sourceHash(WAITING_STYLESHEET)}`,
    "font-src 'self'",
    "img-src 'self'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** Whether a browser asks for a page to show, and not a script, a picture or a program for data. */
function wantsPage(request: IncomingMessage, pathname: string): boolean {
  return (
    (request.method === "GET" || request.method === "HEAD") &&
    !pathname.startsWith("/api/") &&
    pathname !== "/api" &&
    !pathname.startsWith("/assets/") &&
    (request.headers.accept ?? "").includes("text/html")
  );
}

export function createWaitingServer(options: WaitingServerOptions): Server {
  const now = options.now ?? Date.now;
  const { script } = options;
  if (script.trim() === "" || /<\/script/iu.test(script)) {
    throw new Error("The waiting page's script is unavailable.");
  }
  const policy = pagePolicy(script);

  const send = (
    request: IncomingMessage,
    response: ServerResponse,
    status: number,
    headers: Readonly<Record<string, string>>,
    body: string | Uint8Array,
  ): void => {
    const bytes = typeof body === "string" ? Buffer.from(body) : body;
    response.writeHead(status, {
      ...SECURITY_HEADERS,
      ...headers,
      // Whatever is still being sent here isn't read.
      ...(request.method === "GET" || request.method === "HEAD" ? {} : { Connection: "close" }),
      "Content-Length": bytes.byteLength,
    });
    response.end(request.method === "HEAD" ? undefined : bytes);
  };

  const answer = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const pathname = (request.url ?? "/").split("?", 1)[0] ?? "/";
    const reads = request.method === "GET" || request.method === "HEAD";
    if (reads && pathname === WAITING_NOW_PATH) {
      const state = await options.state();
      const headers = {
        "Cache-Control": "no-store",
        "Content-Type": PAGE_TYPE,
        [WAITING_NOW_HEADER]: waitingNow(state),
      };
      send(request, response, 200, headers, waitingCard(state, now()));
      return;
    }
    if (reads && pathname === WAITING_LOGO_PATH) {
      const { logo } = await options.look;
      if (logo !== null) {
        const headers = {
          "Cache-Control": "private, max-age=600",
          "Content-Security-Policy": INSTALLATION_LOGO_CONTENT_SECURITY_POLICY,
          "Content-Type": logo.mediaType,
        };
        send(request, response, 200, headers, logo.bytes);
        return;
      }
    }
    const font =
      pathname === WAITING_FONT_PATHS.robotoLatin
        ? options.fonts.robotoLatin
        : pathname === WAITING_FONT_PATHS.robotoLatinExt
          ? options.fonts.robotoLatinExt
          : undefined;
    if (reads && font !== undefined) {
      send(
        request,
        response,
        200,
        { "Cache-Control": "no-cache", "Content-Type": "font/woff2" },
        font,
      );
      return;
    }
    const { name } = await options.state();
    const away = {
      "Cache-Control": "no-store",
      "Retry-After": RETRY_AFTER_SECONDS,
      ...(name === "restarting" ? {} : { [WAITING_UPDATE_HEADER]: "1" }),
    };
    if (wantsPage(request, pathname)) {
      const look = await options.look;
      const page = waitingPage({
        look: { hasLogo: look.logo !== null, name: look.name },
        now: now(),
        script,
        state: await options.state(),
      });
      const headers = { ...away, "Content-Security-Policy": policy, "Content-Type": PAGE_TYPE };
      send(request, response, 503, headers, page);
      return;
    }
    send(request, response, 503, { ...away, "Content-Type": "text/plain; charset=UTF-8" }, AWAY);
  };

  const server = createServer({ keepAlive: true, requestTimeout: 30_000 }, (request, response) => {
    answer(request, response).catch(() => {
      if (response.headersSent) {
        response.destroy();
      } else {
        send(
          request,
          response,
          503,
          { "Cache-Control": "no-store", "Content-Type": "text/plain" },
          AWAY,
        );
      }
    });
  });
  // Bounded, whoever is asking: a few pages and a poll every two seconds each.
  server.headersTimeout = 10_000;
  server.maxHeadersCount = 200;
  return server;
}

/** How long what was read of the installer's file is used again. */
const STATE_KEPT_MS = 250;

/** At most `limit` bytes of a file as text, or `undefined` when there is no such file or it is longer. */
export async function readBounded(file: string, limit: number): Promise<string | undefined> {
  let handle: FileHandle | undefined;
  try {
    handle = await open(file, "r");
    const buffer = Buffer.alloc(limit + 1);
    let length = 0;
    while (length <= limit) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length);
      if (bytesRead === 0) {
        return buffer.toString("utf8", 0, length);
      }
      length += bytesRead;
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

/** The installer's file, read again when it is asked for. The installer replaces it whole. */
export function watchWaitingState(
  file: string,
  now: () => number = Date.now,
): () => Promise<WaitingState> {
  let kept: Promise<WaitingState> | undefined;
  let keptAt = 0;
  return () => {
    if (kept === undefined || now() - keptAt >= STATE_KEPT_MS) {
      keptAt = now();
      kept = readBounded(file, WAITING_STATE_MAX_BYTES).then((text) =>
        text === undefined ? WAITING_STATE_UNKNOWN : parseWaitingState(text),
      );
    }
    return kept;
  };
}
