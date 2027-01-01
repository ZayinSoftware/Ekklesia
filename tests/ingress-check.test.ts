import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { repositoryRoot } from "./backup-test-support.js";

/**
 * The installer's readiness check (deploy/scripts/ingress-check.mjs), run as the installer runs it, against a proxy at
 * an address of its own. An update asks the new release's proxy this way before it is decided (ADR 0152 §4): an
 * installation reached by its address alone (ADR 0125) has to be asked there as well, and not at the address it names.
 */

const run = promisify(execFile);
const script = path.join(repositoryRoot, "deploy/scripts/ingress-check.mjs");
/** What the installation is reached at: TEST-ONLY names and addresses, where nothing answers. */
const NAME = "ekklesia.example.org";
const ADDRESS = "192.0.2.10";
/** Where the proxy that is asked really is. */
const PROXY = "127.0.0.1";

let directory: string;
let server: Server;
let port: number;
let asked: { host: string | undefined; path: string | undefined; serverName: string | false }[];

beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "ingress-check-"));
  const at = (file: string) => path.join(directory, file);
  const key = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes", "-days", "2"];
  for (const [file, names] of [
    ["site", `DNS:${NAME},IP:${ADDRESS}`],
    ["other", `DNS:other.example.org,IP:${PROXY}`],
  ])
    await run("openssl", [
      ...["req", "-x509", ...key, "-subj", `/CN=${file}`, "-addext", `subjectAltName=${names}`],
      ...["-keyout", at(`${file}.key`), "-out", at(`${file}.crt`)],
    ]);
  const read = async (file: string) => ({
    cert: await readFile(at(`${file}.crt`)),
    key: await readFile(at(`${file}.key`)),
  });
  server = createServer(await read("site"), (request, response) => {
    asked.push({
      host: request.headers.host,
      path: request.url,
      serverName: (request.socket as unknown as { servername: string | false }).servername,
    });
    const origin = `https://${request.headers.host ?? ""}`;
    if (request.url === "/api/v1/health/ready")
      response.setHeader("content-type", "application/json").end("{}");
    else
      response
        .setHeader("content-type", "text/html; charset=utf-8")
        .end(`<meta content="${origin}" name="ekklesia-api-origin" />`);
  });
  await new Promise<void>((resolve) => server.listen(0, PROXY, resolve));
  port = (server.address() as AddressInfo).port;
  await writeFile(
    at("both.crt"),
    Buffer.concat([(await read("site")).cert, (await read("other")).cert]),
  );
});
beforeEach(() => {
  asked = [];
});
afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(directory, { force: true, recursive: true });
});

async function check(installation: string) {
  const result = await run(process.execPath, [script], {
    env: {
      CHECK_ADDRESS: PROXY,
      CHECK_API_ORIGIN: `https://${installation}`,
      CHECK_CA_FILE: path.join(directory, "both.crt"),
      CHECK_DASHBOARD_ORIGIN: `https://${installation}`,
      CHECK_PORT: String(port),
    },
  }).then(
    ({ stdout }) => ({ code: 0, stdout }),
    (error: { code: number; stdout: string }) => ({ code: error.code, stdout: error.stdout }),
  );
  return { code: result.code, lines: result.stdout.trim().split("\n") };
}

describe("the readiness check, sent to a proxy's own address", () => {
  it.each([
    ["a host name", NAME, NAME],
    ["an address alone", ADDRESS, false],
  ] as const)(
    "asks there for an installation reached by %s",
    async (_what, installation, serverName) => {
      const { code, lines } = await check(installation);
      expect(lines).toEqual([
        `ok     the Dashboard at https://${installation}, naming the API's origin`,
        `ok     the API's readiness at https://${installation}, with its database`,
      ]);
      expect(code).toBe(0);
      // It is asked as a browser would ask: by what the installation is reached at, never by the proxy's address.
      expect(asked).toEqual([
        { host: installation, path: "/", serverName },
        { host: installation, path: "/api/v1/health/ready", serverName },
      ]);
    },
  );

  it.each([["elsewhere.example.org"], ["192.0.2.11"]])(
    "refuses a certificate that isn't for %s, whatever address it was sent to",
    async (installation) => {
      const { code, lines } = await check(installation);
      expect(code).toBe(1);
      expect(lines).toEqual([
        `failed the Dashboard at https://${installation}: the certificate could not be verified`,
        `failed the API's readiness at https://${installation}: the certificate could not be verified`,
      ]);
      expect(asked).toEqual([]);
    },
  );

  it("refuses a certificate for the proxy's own address alone", async () => {
    server.setSecureContext({
      cert: await readFile(path.join(directory, "other.crt")),
      key: await readFile(path.join(directory, "other.key")),
    });
    const { code, lines } = await check(ADDRESS);
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("the certificate could not be verified");
    expect(asked).toEqual([]);
  });
});
