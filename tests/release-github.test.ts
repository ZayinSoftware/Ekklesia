// The release tooling's GitHub transport (ADR 0108): a write never follows a redirect, a read follows
// one only to its own origin or an approved HTTPS download origin, and the credential never crosses
// to another origin. These run against stubbed and local servers only, never a real host.

import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  anonymousBytes,
  api,
  assetBytes,
  GITHUB_DOWNLOAD_ORIGINS,
  type GitHubEnvironment,
  request,
  ServerError,
  uploadAsset,
} from "../scripts/release-github.ts";
import { environmentFromProcess, git, type ReleaseEnvironment } from "../scripts/release.ts";

const execFileAsync = promisify(execFile);

const TOKEN = "ghs_never-leaves-the-api-host";
const API = "https://api.github.example";
const UPLOADS = "https://uploads.github.example";
const WEB = "https://github.example";
const STORAGE = "https://release-assets.githubusercontent.com";

interface Call {
  readonly url: string;
  readonly method: string;
  readonly authorization: string | undefined;
  readonly body: unknown;
}

/** A fetch that answers each URL from `routes`, recording every request it was sent. */
function stubbed(routes: Record<string, () => Response>): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const stub = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({
      authorization: headers.Authorization,
      body: init?.body ?? null,
      method: init?.method ?? "GET",
      url,
    });
    const route = routes[url];
    if (route === undefined) throw new Error(`unexpected request to ${url}`);
    return route();
  }) as typeof fetch;
  return { calls, fetch: stub };
}

const redirect =
  (location: string, status = 302) =>
  () =>
    new Response(null, { headers: { location }, status });
const ok =
  (body = "{}") =>
  () =>
    new Response(body, { status: 200 });

function environment(fetcher: typeof fetch, overrides: Partial<GitHubEnvironment> = {}) {
  return {
    apiUrl: API,
    downloadOrigins: GITHUB_DOWNLOAD_ORIGINS,
    fetch: fetcher,
    repository: "Owner/Repo",
    serverUrl: WEB,
    token: TOKEN,
    uploadsUrl: UPLOADS,
    ...overrides,
  } satisfies GitHubEnvironment;
}

async function failure(promise: Promise<unknown>): Promise<ServerError> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ServerError);
  return error as ServerError;
}

const servers: Server[] = [];
const directories: string[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise((resolve) => server.close(resolve));
  }
  for (const directory of directories.splice(0))
    await rm(directory, { force: true, recursive: true });
});

async function listen(handler: (request: IncomingMessage) => [number, Record<string, string>]) {
  const server = createServer((request, response) => {
    const [status, headers] = handler(request);
    response.writeHead(status, headers);
    response.end();
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("a write never follows a redirect", () => {
  for (const status of [301, 302, 303, 307, 308]) {
    for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
      it(`refuses a ${method} answered with ${status}, and sends its body nowhere else`, async () => {
        const url = `${API}/repos/Owner/Repo/releases/1`;
        // Even a destination that a download could follow to never receives the write.
        const { calls, fetch } = stubbed({
          [url]: redirect(`${STORAGE}/elsewhere`, status),
          [`${STORAGE}/elsewhere`]: ok(),
        });
        const error = await failure(
          api(environment(fetch), method, "/releases/1", { json: { body: "the notes" } }),
        );
        expect(error.message).toBe(
          `${method} /repos/Owner/Repo/releases/1 was redirected, and a write never follows a redirect.`,
        );
        expect(calls.map((call) => call.url)).toEqual([url]);
        expect(error.message).not.toContain(TOKEN);
      });
    }
  }

  it("sends a write's body only to the URL it named, over real HTTP", async () => {
    const received: string[] = [];
    const sink = await listen((incoming) => {
      received.push(`${incoming.method} ${incoming.url}`);
      return [201, {}];
    });
    for (const status of [302, 307, 308]) {
      const github = await listen(() => [status, { location: `${sink}/collect` }]);
      const error = await failure(
        api(
          environment(fetch, {
            apiUrl: github,
            downloadOrigins: [sink],
            uploadsUrl: github,
          }),
          "POST",
          "/releases",
          { json: { body: "the notes", tag_name: "v0.2.11" } },
        ),
      );
      expect(error.message).toMatch(/a write never follows a redirect/u);
    }
    expect(received).toEqual([]);
  });

  it("refuses an asset upload answered with a redirect, and uploads its bytes nowhere else", async () => {
    const url = `${UPLOADS}/repos/Owner/Repo/releases/7/assets?name=a.tgz`;
    const { calls, fetch } = stubbed({
      [url]: redirect(`${UPLOADS}/repos/Owner/Repo/releases/8/assets?name=a.tgz`, 307),
    });
    await failure(uploadAsset(environment(fetch), 7, "a.tgz", new Uint8Array([1, 2, 3])));
    expect(calls).toHaveLength(1);
  });
});

describe("a read follows a redirect only to its own origin or an approved HTTPS download origin", () => {
  it("follows a download to GitHub's storage without the credential", async () => {
    const url = `${API}/repos/Owner/Repo/releases/assets/5`;
    const stored = `${STORAGE}/github-production-release-asset/5?signature=x`;
    const { calls, fetch } = stubbed({ [stored]: ok("bytes"), [url]: redirect(stored) });
    const bytes = await assetBytes(environment(fetch), 5);
    expect(Buffer.from(bytes).toString()).toBe("bytes");
    expect(calls.map((call) => [call.url, call.authorization])).toEqual([
      [url, `Bearer ${TOKEN}`],
      [stored, undefined],
    ]);
  });

  it("keeps the credential on a redirect within the API host", async () => {
    const url = `${API}/repos/Owner/Old/releases`;
    const moved = `${API}/repositories/42/releases`;
    const { calls, fetch } = stubbed({ [moved]: ok("[]"), [url]: redirect(moved, 301) });
    await request(environment(fetch), "GET", url);
    expect(calls.map((call) => call.authorization)).toEqual([`Bearer ${TOKEN}`, `Bearer ${TOKEN}`]);
  });

  it("never forwards the credential to another origin, even one it may be sent to directly", async () => {
    const url = `${API}/repos/Owner/Repo/releases/assets/5`;
    const other = `${UPLOADS}/somewhere`;
    const { calls, fetch } = stubbed({
      [other]: ok(),
      [url]: redirect(other),
    });
    await request(environment(fetch, { downloadOrigins: [UPLOADS] }), "GET", url);
    expect(calls.map((call) => call.authorization)).toEqual([`Bearer ${TOKEN}`, undefined]);
  });

  it("refuses a redirect to a host that is not an approved download origin", async () => {
    const url = `${API}/repos/Owner/Repo/releases/assets/5`;
    const { calls, fetch } = stubbed({
      "https://attacker.example/collect": ok(),
      [url]: redirect("https://attacker.example/collect"),
    });
    const error = await failure(assetBytes(environment(fetch), 5));
    expect(error.message).toBe(
      "GET /repos/Owner/Repo/releases/assets/5 was redirected to a host that is not an approved download origin.",
    );
    expect(calls).toHaveLength(1);
  });

  it("refuses a redirect from GitHub to a loopback address", async () => {
    const url = `${API}/repos/Owner/Repo/releases/assets/5`;
    const { calls, fetch } = stubbed({
      "http://127.0.0.1:8080/x": ok(),
      [url]: redirect("http://127.0.0.1:8080/x"),
    });
    await failure(assetBytes(environment(fetch), 5));
    expect(calls).toHaveLength(1);
  });

  it("refuses a redirect from HTTPS to plain HTTP, even on an approved host", async () => {
    const url = `${API}/repos/Owner/Repo/releases/assets/5`;
    const plain = "http://release-assets.githubusercontent.com/x";
    const { calls, fetch } = stubbed({ [plain]: ok(), [url]: redirect(plain) });
    await failure(
      assetBytes(environment(fetch, { downloadOrigins: [STORAGE, new URL(plain).origin] }), 5),
    ).then((error) =>
      expect(error.message).toBe(
        "GET /repos/Owner/Repo/releases/assets/5 was redirected to a destination that is not HTTPS.",
      ),
    );
    expect(calls).toHaveLength(1);
  });

  it("refuses a redirect that is not a URL, and a chain that never ends", async () => {
    const url = `${API}/repos/Owner/Repo/releases/assets/5`;
    const broken = stubbed({ [url]: redirect("http://[::1") });
    await failure(assetBytes(environment(broken.fetch), 5));
    const looping = stubbed({ [url]: redirect(url) });
    const error = await failure(assetBytes(environment(looping.fetch), 5));
    expect(error.message).toMatch(/redirected too often/u);
    expect(looping.calls).toHaveLength(4);
  });

  it("reads a published download only from this GitHub's web or API host", async () => {
    const { calls, fetch } = stubbed({});
    const error = await failure(
      anonymousBytes(environment(fetch), "https://attacker.example/Owner/Repo/releases/download/x"),
    );
    expect(error.message).toMatch(/is not a download from this GitHub/u);
    expect(calls).toHaveLength(0);
  });

  it("approves only GitHub's HTTPS release storage in a real run, whatever the variables say", () => {
    expect(GITHUB_DOWNLOAD_ORIGINS.length).toBeGreaterThan(0);
    for (const origin of GITHUB_DOWNLOAD_ORIGINS) {
      expect(new URL(origin).protocol).toBe("https:");
      expect(new URL(origin).origin).toBe(origin);
    }
    expect(Object.isFrozen(GITHUB_DOWNLOAD_ORIGINS)).toBe(true);
    const saved = { ...process.env };
    try {
      Object.assign(process.env, {
        EKKLESIA_PACKAGES_REGISTRY: "https://registry.npmjs.org/",
        GITHUB_API_URL: "https://api.github.com",
        GITHUB_DOWNLOAD_ORIGINS: "https://attacker.example",
        GITHUB_REPOSITORY: "Owner/Repo",
        GITHUB_SERVER_URL: "https://github.com",
        RELEASE_DOWNLOAD_ORIGINS: "https://attacker.example",
      });
      expect(environmentFromProcess().downloadOrigins).toBe(GITHUB_DOWNLOAD_ORIGINS);
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    }
  });
});

describe("Git never follows a redirect", () => {
  it("sends neither the push nor the credential to the host a redirect names", async () => {
    const received: { url: string; authorized: boolean }[] = [];
    const sink = await listen((request) => {
      received.push({
        authorized: request.headers.authorization !== undefined,
        url: request.url ?? "",
      });
      return [404, {}];
    });
    const server = await listen((request) => [302, { location: `${sink}${request.url ?? "/"}` }]);
    const workdir = await mkdtemp(path.join(tmpdir(), "release-git-redirect-"));
    directories.push(workdir);
    await execFileAsync("git", ["init", "--quiet", workdir]);
    const environment: ReleaseEnvironment = {
      apiUrl: server,
      downloadOrigins: [],
      fetch,
      registry: "http://127.0.0.1:9/",
      repository: "Owner/Repo",
      serverUrl: server,
      token: TOKEN,
      uploadsUrl: server,
      workdir,
    };
    const error = await git(environment, ["ls-remote", `${server}/Owner/Repo.git`], {
      authenticated: true,
    }).then(
      () => undefined,
      (caught: unknown) => caught as Error,
    );
    expect(error?.message).toMatch(/^git ls-remote failed: /u);
    expect(error?.message).not.toContain(TOKEN);
    expect(received).toEqual([]);
  });
});
