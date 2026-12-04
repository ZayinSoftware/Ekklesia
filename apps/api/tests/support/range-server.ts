import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A stub range server for the breach check (ADR 0101 §6): HTTPS on 127.0.0.1, speaking Pwned
 * Passwords' range protocol with padding. Its certificate is made by `openssl` for this run only, in
 * a temporary directory, never committed: a process trusts it through `ca` (in-process tests) or
 * NODE_EXTRA_CA_CERTS (a child command), exactly as an installation trusts its private CA.
 */
export interface RangeServer {
  /** The setting's value: `https://127.0.0.1:<port>`. */
  readonly base: string;
  /** The certificate, to trust in-process. */
  readonly ca: string;
  /** The certificate's file, for NODE_EXTRA_CA_CERTS. */
  readonly caFile: string;
  /** Every request's path, in order: only ever `/range/<prefix>`. */
  readonly requests: string[];
  /** Every request's headers, in order. */
  readonly headers: Record<string, string | string[] | undefined>[];
  /** How it answers: as a healthy service, with a status, or never (it stalls). */
  answer(mode: "healthy" | "stall" | number): void;
  /** Passwords the healthy service has seen in breaches. */
  readonly compromised: Set<string>;
  close(): Promise<void>;
}

const sha1 = (value: string) =>
  createHash("sha1").update(value, "utf8").digest("hex").toUpperCase();

export async function startRangeServer(): Promise<RangeServer> {
  const directory = mkdtempSync(join(tmpdir(), "range-server-"));
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      join(directory, "key.pem"),
      "-out",
      join(directory, "cert.pem"),
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  const caFile = join(directory, "cert.pem");
  const ca = readFileSync(caFile, "utf8");
  const requests: string[] = [];
  const headers: Record<string, string | string[] | undefined>[] = [];
  const compromised = new Set<string>();
  let mode: "healthy" | "stall" | number = "healthy";
  const server = createServer(
    { cert: ca, key: readFileSync(join(directory, "key.pem")) },
    (request, response) => {
      requests.push(request.url ?? "");
      headers.push({ ...request.headers });
      if (mode === "stall") {
        // Accepted, and never answered: the client's deadline must end it.
        return;
      }
      if (mode !== "healthy") {
        response.writeHead(mode);
        response.end();
        return;
      }
      const prefix = (request.url ?? "").replace("/range/", "");
      const lines: string[] = [];
      for (const password of compromised) {
        for (const hash of new Set([sha1(password), sha1(password.normalize("NFKC"))])) {
          if (hash.startsWith(prefix)) {
            lines.push(`${hash.slice(5)}:42`);
          }
        }
      }
      // Padding, as the real service sends it: count 0, interleaved.
      for (let index = 0; index < 800; index += 1) {
        lines.push(`${sha1(`padding ${prefix} ${index}`).slice(5)}:0`);
      }
      response.end(lines.join("\r\n"));
    },
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    answer: (next) => {
      mode = next;
    },
    base: `https://127.0.0.1:${port}`,
    ca,
    caFile,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      rmSync(directory, { force: true, recursive: true });
    },
    compromised,
    headers,
    requests,
  };
}

/** A port on 127.0.0.1 where nothing listens: a service that is down. */
export async function closedPort(): Promise<number> {
  const { createServer: createPlainServer } = await import("node:net");
  return await new Promise<number>((resolve) => {
    const probe = createPlainServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}
