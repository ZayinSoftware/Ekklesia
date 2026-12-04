// The npm staging shim (scripts/lib/npm-staging/shim.ts), in front of a small in-memory registry that
// stands in for Verdaccio. tests/npm-staging.integration.ts runs the real npm CLI against the shim in
// front of the real Verdaccio; these tests pin each rule the release tooling relies on.
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeGitHub } from "../scripts/lib/fake-github/server.ts";
import { NpmStagingShim, PLACEHOLDER_VERSION } from "../scripts/lib/npm-staging/shim.ts";

const UPSTREAM_TOKEN = "upstream-publisher-token";

/** A registry that only publishes, reads and moves dist-tags: what the shim forwards to. */
class StubRegistry {
  readonly packuments = new Map<string, Record<string, unknown>>();
  readonly tarballs = new Map<string, Buffer>();
  readonly writes: string[] = [];
  #server: Server | undefined;
  origin = "";

  async start(): Promise<void> {
    const server = createServer((request, response) => {
      this.#handle(request).then(
        ({ status, body }) => {
          const bytes = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
          response.writeHead(status, {
            "content-type": Buffer.isBuffer(body) ? "application/octet-stream" : "application/json",
          });
          response.end(bytes);
        },
        () => {
          response.writeHead(500);
          response.end();
        },
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    this.#server = server;
    this.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.#server?.closeAllConnections();
      this.#server?.close(() => resolve());
    });
  }

  async #handle(request: IncomingMessage): Promise<{ status: number; body: unknown }> {
    const url = new URL(request.url ?? "/", this.origin);
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const authorized = request.headers.authorization === `Bearer ${UPSTREAM_TOKEN}`;
    const tarball = url.pathname.match(/^\/(.+)\/-\/[^/]+\.tgz$/);
    if (tarball !== null && request.method === "GET") {
      const bytes = this.tarballs.get(decodeURIComponent(url.pathname));
      return bytes === undefined ? { status: 404, body: {} } : { status: 200, body: bytes };
    }
    const tags = url.pathname.match(/^\/-\/package\/([^/]+)\/dist-tags\/([^/]+)$/);
    if (tags !== null && request.method === "PUT") {
      if (!authorized) return { status: 401, body: {} };
      const packument = this.packuments.get(decodeURIComponent(tags[1] as string));
      if (packument === undefined) return { status: 404, body: {} };
      (packument["dist-tags"] as Record<string, string>)[tags[2] as string] = JSON.parse(
        body.toString(),
      );
      this.writes.push(`dist-tag ${tags[2]}`);
      return { status: 201, body: { ok: true } };
    }
    const name = decodeURIComponent(url.pathname.slice(1));
    if (request.method === "GET") {
      const packument = this.packuments.get(name);
      return packument === undefined ? { status: 404, body: {} } : { status: 200, body: packument };
    }
    if (request.method === "PUT") {
      if (!authorized) return { status: 401, body: {} };
      const document = JSON.parse(body.toString()) as {
        versions: Record<string, { dist: Record<string, unknown> }>;
        "dist-tags": Record<string, string>;
        _attachments?: Record<string, { data: string }>;
      };
      const packument = this.packuments.get(name) ?? { name, versions: {}, "dist-tags": {} };
      const versions = packument.versions as Record<string, unknown>;
      for (const [version, manifest] of Object.entries(document.versions)) {
        const file = `/${name}/-/${name.split("/").pop()}-${version}.tgz`;
        const attachment = document._attachments?.[`${name}-${version}.tgz`];
        if (attachment !== undefined)
          this.tarballs.set(file, Buffer.from(attachment.data, "base64"));
        // Like Verdaccio, it serves a version's tarball from its own address, and only when the
        // version's metadata names one: npm cannot install a version whose metadata has none.
        versions[version] =
          manifest.dist.tarball === undefined
            ? manifest
            : { ...manifest, dist: { ...manifest.dist, tarball: `${this.origin}${file}` } };
      }
      Object.assign(packument["dist-tags"] as object, document["dist-tags"]);
      this.packuments.set(name, packument);
      this.writes.push(`put ${name} ${Object.keys(document.versions).join(",")}`);
      return { status: 201, body: { ok: true } };
    }
    return { status: 405, body: {} };
  }
}

function integrityOf(bytes: Buffer): string {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

/** A provenance bundle whose statement names `subjectBytes` by its sha512, as npm's does. */
function provenanceBundle(subjectBytes: Buffer): Record<string, unknown> {
  const statement = {
    _type: "https://in-toto.io/Statement/v1",
    subject: [
      {
        name: "pkg:npm/x",
        digest: { sha512: createHash("sha512").update(subjectBytes).digest("hex") },
      },
    ],
    predicateType: "https://slsa.dev/provenance/v1",
    predicate: {},
  };
  return {
    mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json",
    dsseEnvelope: {
      payload: Buffer.from(JSON.stringify(statement)).toString("base64"),
      payloadType: "application/vnd.in-toto+json",
    },
  };
}

/** The document `npm publish` and `npm stage publish` send (libnpmpublish). */
function publishDocument(
  name: string,
  version: string,
  tarball: Buffer,
  options: { tag?: string; provenance?: Record<string, unknown>; integrity?: string } = {},
): Record<string, unknown> {
  const attachments: Record<string, unknown> = {
    [`${name}-${version}.tgz`]: {
      content_type: "application/octet-stream",
      data: tarball.toString("base64"),
      length: tarball.length,
    },
  };
  if (options.provenance !== undefined) {
    const data = JSON.stringify(options.provenance);
    attachments[`${name}-${version}.sigstore`] = {
      content_type: "application/json",
      data,
      length: data.length,
    };
  }
  return {
    _id: name,
    name,
    "dist-tags": { [options.tag ?? "ekklesia-staging"]: version },
    versions: {
      [version]: {
        name,
        version,
        _id: `${name}@${version}`,
        dist: {
          integrity: options.integrity ?? integrityOf(tarball),
          shasum: createHash("sha1").update(tarball).digest("hex"),
          // libnpmpublish names the tarball at the registry it publishes to.
          tarball: `http://registry.invalid/${name}/-/${name}-${version}.tgz`,
        },
      },
    },
    access: "public",
    _attachments: attachments,
  };
}

const escapedName = (name: string) => name.replace("/", "%2f");

let registry: StubRegistry;
let github: FakeGitHub;
let shim: NpmStagingShim;
let maintainer: { token: string; otp: string };
let repository: string;
let counter = 0;

/** A fresh package name per test, so tests do not share state. */
function freshName(): string {
  counter += 1;
  return `@ekklesia/package-${counter}`;
}

async function call(
  method: string,
  pathname: string,
  options: { token?: string; otp?: string; body?: unknown } = {},
): Promise<{ status: number; json: unknown; headers: Headers; bytes: Buffer }> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (options.token !== undefined) headers.authorization = `Bearer ${options.token}`;
  if (options.otp !== undefined) headers["npm-otp"] = options.otp;
  const init: RequestInit = { method, headers };
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }
  const response = await fetch(`${shim.origin}${pathname}`, init);
  const bytes = Buffer.from(await response.arrayBuffer());
  let json: unknown;
  try {
    json = JSON.parse(bytes.toString("utf8"));
  } catch {
    json = undefined;
  }
  return { status: response.status, json, headers: response.headers, bytes };
}

async function stage(
  name: string,
  version: string,
  token: string,
  options: Parameters<typeof publishDocument>[3] = {},
) {
  const tarball = Buffer.from(`${name}@${version} ${Math.random()}`);
  const response = await call("POST", `/-/stage/package/${escapedName(name)}`, {
    token,
    body: publishDocument(name, version, tarball, options),
  });
  return {
    ...response,
    tarball,
    stageId: (response.json as { stageId?: string } | undefined)?.stageId,
  };
}

async function idToken(claims: Record<string, unknown> = {}, audience?: string): Promise<string> {
  const job = github.issueJobCredentials({
    repository,
    contents: "read",
    claims: { environment: "release", ...claims },
  });
  const wanted = audience ?? `npm:${new URL(shim.origin).hostname}`;
  const response = await fetch(`${job.idTokenRequestUrl}&audience=${encodeURIComponent(wanted)}`, {
    headers: { authorization: `Bearer ${job.idTokenRequestToken}` },
  });
  return ((await response.json()) as { value: string }).value;
}

async function exchange(name: string, token: string) {
  return call("POST", `/-/npm/v1/oidc/token/exchange/package/${escapedName(name)}`, { token });
}

beforeAll(async () => {
  registry = new StubRegistry();
  await registry.start();
  github = new FakeGitHub();
  const origins = await github.start();
  repository = github.createRepository({
    owner: "example-org",
    name: "example",
    visibility: "private",
  }).fullName;
  const configuration = (await (
    await fetch(`${origins.actions}/.well-known/openid-configuration`)
  ).json()) as {
    issuer: string;
    jwks_uri: string;
  };
  shim = new NpmStagingShim({
    upstream: registry.origin,
    upstreamToken: UPSTREAM_TOKEN,
    oidc: { issuer: configuration.issuer, jwksUrl: configuration.jwks_uri },
  });
  await shim.start();
  maintainer = shim.addMaintainer("maintainer");
});

afterAll(async () => {
  await shim?.stop();
  await github?.stop();
  await registry?.stop();
});

beforeEach(() => {
  registry.writes.length = 0;
});

describe("staging", () => {
  it("stages a new package behind a placeholder and publishes nothing until approval", async () => {
    const name = freshName();
    const staged = await stage(name, "0.2.11", maintainer.token);
    expect(staged.status).toBe(201);
    expect(staged.stageId).toMatch(/^[0-9a-f-]{36}$/);

    // npm creates the package with a placeholder version, so it exists before anything is approved.
    const packument = (await call("GET", `/${escapedName(name)}`)).json as {
      versions: Record<string, { dist: { integrity: string; tarball?: string } }>;
      "dist-tags": Record<string, string>;
    };
    expect(Object.keys(packument.versions)).toEqual([PLACEHOLDER_VERSION]);
    expect(packument["dist-tags"]).toEqual({ latest: PLACEHOLDER_VERSION });
    // The placeholder installs, as npm's does: its metadata names a tarball the registry serves.
    const placeholder = packument.versions[PLACEHOLDER_VERSION]?.dist;
    expect(placeholder?.tarball).toBeDefined();
    const served = await fetch(placeholder?.tarball as string);
    expect(served.status).toBe(200);
    expect(integrityOf(Buffer.from(await served.arrayBuffer()))).toBe(placeholder?.integrity);

    const list = (
      await call("GET", `/-/stage?package=${encodeURIComponent(name)}`, { token: maintainer.token })
    ).json as { items: Array<Record<string, unknown>>; total: number };
    expect(list.total).toBe(1);
    expect(list.items[0]).toMatchObject({
      id: staged.stageId,
      packageName: name,
      version: "0.2.11",
      tag: "ekklesia-staging",
      actorType: "user",
      status: "pending",
      integrity: integrityOf(staged.tarball),
    });
    const view = await call("GET", `/-/stage/${staged.stageId}`, { token: maintainer.token });
    expect(view.json).toMatchObject({ id: staged.stageId, version: "0.2.11" });
    const download = await call("GET", `/-/stage/${staged.stageId}/tarball`, {
      token: maintainer.token,
    });
    expect(download.bytes.equals(staged.tarball)).toBe(true);
  });

  it("pages the list of staged versions as npm reads it", async () => {
    const name = freshName();
    for (const version of ["1.0.0", "1.0.1", "1.0.2"]) {
      expect((await stage(name, version, maintainer.token)).status).toBe(201);
    }
    const first = (
      await call("GET", `/-/stage?package=${encodeURIComponent(name)}&page=0&perPage=2`, {
        token: maintainer.token,
      })
    ).json as { items: unknown[]; total: number };
    const second = (
      await call("GET", `/-/stage?package=${encodeURIComponent(name)}&page=1&perPage=2`, {
        token: maintainer.token,
      })
    ).json as { items: unknown[]; total: number };
    expect([first.items.length, second.items.length, first.total]).toEqual([2, 1, 3]);
  });

  it("refuses a version already published, one already pending, and a malformed publication", async () => {
    const name = freshName();
    const first = await stage(name, "1.0.0", maintainer.token);
    expect((await stage(name, "1.0.0", maintainer.token)).status).toBe(409);
    expect(
      (
        await call("POST", `/-/stage/${first.stageId}/approve`, {
          token: maintainer.token,
          otp: maintainer.otp,
        })
      ).status,
    ).toBe(200);
    expect((await stage(name, "1.0.0", maintainer.token)).status).toBe(403);
    expect(
      (await stage(name, "1.0.1", maintainer.token, { integrity: "sha512-AAAA" })).status,
    ).toBe(400);
    const twoVersions = publishDocument(name, "1.0.2", Buffer.from("x"));
    (twoVersions.versions as Record<string, unknown>)["1.0.3"] = {};
    expect(
      (
        await call("POST", `/-/stage/package/${escapedName(name)}`, {
          token: maintainer.token,
          body: twoVersions,
        })
      ).status,
    ).toBe(400);
  });

  it("refuses staging without credentials and with an unknown token", async () => {
    const name = freshName();
    const document = publishDocument(name, "1.0.0", Buffer.from("x"));
    expect(
      (await call("POST", `/-/stage/package/${escapedName(name)}`, { body: document })).status,
    ).toBe(401);
    expect(
      (
        await call("POST", `/-/stage/package/${escapedName(name)}`, {
          token: "npm_unknown",
          body: document,
        })
      ).status,
    ).toBe(401);
  });
});

describe("approval and rejection", () => {
  it("asks for the one-time password, then publishes with the staged tag", async () => {
    const name = freshName();
    const staged = await stage(name, "0.2.11", maintainer.token);
    const missing = await call("POST", `/-/stage/${staged.stageId}/approve`, {
      token: maintainer.token,
    });
    expect(missing.status).toBe(401);
    expect(missing.headers.get("www-authenticate")).toBe("OTP");
    const wrong = await call("POST", `/-/stage/${staged.stageId}/approve`, {
      token: maintainer.token,
      otp: "000000",
    });
    expect(wrong.status).toBe(401);
    expect(registry.writes.filter((write) => write.includes("0.2.11"))).toEqual([]);

    const approved = await call("POST", `/-/stage/${staged.stageId}/approve`, {
      token: maintainer.token,
      otp: maintainer.otp,
    });
    expect(approved.status).toBe(200);
    const packument = (await call("GET", `/${escapedName(name)}`)).json as {
      versions: Record<string, { dist: { integrity: string; tarball: string } }>;
      "dist-tags": Record<string, string>;
    };
    expect(packument["dist-tags"]).toMatchObject({
      latest: PLACEHOLDER_VERSION,
      "ekklesia-staging": "0.2.11",
    });
    expect(packument.versions["0.2.11"]?.dist.integrity).toBe(integrityOf(staged.tarball));
    // Tarballs are named under the shim, never the registry behind it.
    expect(packument.versions["0.2.11"]?.dist.tarball.startsWith(`${shim.origin}/`)).toBe(true);
    const tarball = await fetch(packument.versions["0.2.11"]?.dist.tarball as string);
    expect(Buffer.from(await tarball.arrayBuffer()).equals(staged.tarball)).toBe(true);
    expect(shim.stages().find((item) => item.id === staged.stageId)?.status).toBe("published");
    expect(
      (
        await call("POST", `/-/stage/${staged.stageId}/approve`, {
          token: maintainer.token,
          otp: maintainer.otp,
        })
      ).status,
    ).toBe(409);
    // A published version leaves the list of staged ones.
    const list = (
      await call("GET", `/-/stage?package=${encodeURIComponent(name)}`, { token: maintainer.token })
    ).json;
    expect(list).toEqual({ items: [], total: 0 });
  });

  it("rejects with the one-time password, and a rejected version can be staged again", async () => {
    const name = freshName();
    const staged = await stage(name, "1.0.0", maintainer.token);
    expect(
      (await call("DELETE", `/-/stage/${staged.stageId}`, { token: maintainer.token })).status,
    ).toBe(401);
    expect(
      (
        await call("DELETE", `/-/stage/${staged.stageId}`, {
          token: maintainer.token,
          otp: maintainer.otp,
        })
      ).status,
    ).toBe(200);
    expect(
      (await call("GET", `/-/stage/${staged.stageId}`, { token: maintainer.token })).status,
    ).toBe(404);
    expect((await stage(name, "1.0.0", maintainer.token)).status).toBe(201);
  });

  it("leaves a version pending when its approval fails, as one item of a batch can", async () => {
    const name = freshName();
    const staged = await stage(name, "1.0.0", maintainer.token);
    shim.failApproval(staged.stageId as string);
    expect(
      (
        await call("POST", `/-/stage/${staged.stageId}/approve`, {
          token: maintainer.token,
          otp: maintainer.otp,
        })
      ).status,
    ).toBe(500);
    expect(shim.stages().find((item) => item.id === staged.stageId)?.status).toBe("pending");
    expect(
      (
        await call("POST", `/-/stage/${staged.stageId}/approve`, {
          token: maintainer.token,
          otp: maintainer.otp,
        })
      ).status,
    ).toBe(200);
  });

  it("lets only a signed-in maintainer list, read, approve or reject", async () => {
    const name = freshName();
    const staged = await stage(name, "1.0.0", maintainer.token);
    const tokenOnly = shim.issueStageOnlyToken("release", "@ekklesia");
    for (const [method, pathname] of [
      ["GET", "/-/stage"],
      ["GET", `/-/stage/${staged.stageId}`],
      ["GET", `/-/stage/${staged.stageId}/tarball`],
      ["POST", `/-/stage/${staged.stageId}/approve`],
      ["DELETE", `/-/stage/${staged.stageId}`],
    ] as const) {
      expect((await call(method, pathname)).status).toBe(401);
      expect((await call(method, pathname, { token: tokenOnly, otp: maintainer.otp })).status).toBe(
        403,
      );
    }
  });
});

describe("the bootstrap token", () => {
  it("stages in its scope only, cannot publish directly, and stops when tokens are disallowed", async () => {
    const token = shim.issueStageOnlyToken("bootstrap", "@ekklesia");
    const name = freshName();
    const staged = await stage(name, "0.2.11", token);
    expect(staged.status).toBe(201);
    expect(shim.stages().find((item) => item.id === staged.stageId)?.actorType).toBe("token");
    expect((await stage("@someone/else", "1.0.0", token)).status).toBe(403);

    const direct = await call("PUT", `/${escapedName(name)}`, {
      token,
      body: publishDocument(name, "0.2.12", Buffer.from("direct")),
    });
    expect(direct.status).toBe(403);

    shim.setDisallowTokens(name, true);
    expect((await stage(name, "0.2.12", token)).status).toBe(403);
    shim.revokeToken(token);
    expect((await stage(freshName(), "1.0.0", token)).status).toBe(401);
  });

  it("expires", async () => {
    const token = shim.issueStageOnlyToken("bootstrap", "@ekklesia", -1);
    expect((await stage(freshName(), "1.0.0", token)).status).toBe(401);
  });

  it("may move a dist-tag, as the first publication's run does", async () => {
    const token = shim.issueStageOnlyToken("bootstrap", "@ekklesia");
    const name = freshName();
    const staged = await stage(name, "0.2.11", token);
    await call("POST", `/-/stage/${staged.stageId}/approve`, {
      token: maintainer.token,
      otp: maintainer.otp,
    });
    const moved = await call("PUT", `/-/package/${escapedName(name)}/dist-tags/latest`, {
      token,
      body: "0.2.11",
    });
    expect(moved.status).toBe(201);
    expect(registry.writes).toContain("dist-tag latest");
  });
});

describe("trusted publishing", () => {
  const publisher = {
    repository: "example-org/example",
    workflow: "release.yml",
    environment: "release",
  };

  it("exchanges the release job's ID token for a token on that one package", async () => {
    const name = freshName();
    shim.setTrustedPublisher(name, publisher);
    const exchanged = await exchange(name, await idToken());
    expect(exchanged.status).toBe(201);
    const token = (exchanged.json as { token: string }).token;
    const staged = await stage(name, "0.2.12", token);
    expect(staged.status).toBe(201);
    expect(shim.stages().find((item) => item.id === staged.stageId)).toMatchObject({
      actorType: "oidc",
      actor: "example-org/example (oidc)",
    });
    const other = freshName();
    shim.setTrustedPublisher(other, publisher);
    expect((await stage(other, "1.0.0", token)).status).toBe(403);
  });

  it("refuses an ID token for another audience, workflow, environment or repository", async () => {
    const name = freshName();
    shim.setTrustedPublisher(name, publisher);
    expect((await exchange(name, await idToken({}, "npm:registry.npmjs.org"))).status).toBe(401);
    expect((await exchange(name, "not-a-jwt")).status).toBe(401);
    expect(
      (
        await exchange(
          name,
          await idToken({
            workflow_ref: "example-org/example/.github/workflows/ci.yml@refs/heads/main",
          }),
        )
      ).status,
    ).toBe(403);
    expect((await exchange(name, await idToken({ environment: "staging" }))).status).toBe(403);
    expect((await exchange(name, await idToken({ repository: "someone/example" }))).status).toBe(
      403,
    );
  });

  it("has nothing to exchange for a package without a trusted publisher", async () => {
    expect((await exchange(freshName(), await idToken())).status).toBe(404);
  });

  it("allows staging and dist-tags but not direct publishing or deprecation", async () => {
    const name = freshName();
    shim.setTrustedPublisher(name, publisher);
    const token = (await exchange(name, await idToken())).json as { token: string };
    const staged = await stage(name, "1.0.0", token.token);
    await call("POST", `/-/stage/${staged.stageId}/approve`, {
      token: maintainer.token,
      otp: maintainer.otp,
    });

    expect(
      (
        await call("PUT", `/${escapedName(name)}`, {
          token: token.token,
          body: publishDocument(name, "1.0.1", Buffer.from("direct")),
        })
      ).status,
    ).toBe(403);
    const packument = (await call("GET", `/${escapedName(name)}`)).json as {
      versions: Record<string, Record<string, unknown>>;
    };
    const deprecated = {
      ...packument,
      versions: { [PLACEHOLDER_VERSION]: { deprecated: "placeholder" } },
    };
    expect(
      (await call("PUT", `/${escapedName(name)}`, { token: token.token, body: deprecated })).status,
    ).toBe(403);
    expect(
      (
        await call("PUT", `/-/package/${escapedName(name)}/dist-tags/latest`, {
          token: token.token,
          body: "1.0.0",
        })
      ).status,
    ).toBe(201);

    shim.setTrustedPublisher(name, { ...publisher, allowDistTag: false });
    expect(
      (
        await call("PUT", `/-/package/${escapedName(name)}/dist-tags/next`, {
          token: token.token,
          body: "1.0.0",
        })
      ).status,
    ).toBe(403);
    shim.setTrustedPublisher(name, { ...publisher, allowPublish: true });
    expect(
      (
        await call("PUT", `/${escapedName(name)}`, {
          token: token.token,
          body: publishDocument(name, "1.0.1", Buffer.from("direct")),
        })
      ).status,
    ).toBe(201);
  });
});

describe("provenance", () => {
  it("keeps a bundle that names the tarball and serves it once the version is published", async () => {
    const name = freshName();
    const tarball = Buffer.from(`${name} with provenance`);
    const bundle = provenanceBundle(tarball);
    const staged = await call("POST", `/-/stage/package/${escapedName(name)}`, {
      token: maintainer.token,
      body: publishDocument(name, "1.0.0", tarball, { provenance: bundle }),
    });
    expect(staged.status).toBe(201);
    const stageId = (staged.json as { stageId: string }).stageId;
    expect((await call("GET", `/-/npm/v1/attestations/${name}@1.0.0`)).status).toBe(404);
    await call("POST", `/-/stage/${stageId}/approve`, {
      token: maintainer.token,
      otp: maintainer.otp,
    });

    const attestations = await call("GET", `/-/npm/v1/attestations/${name}@1.0.0`);
    expect(attestations.json).toEqual({
      attestations: [{ predicateType: "https://slsa.dev/provenance/v1", bundle }],
    });
    const packument = (await call("GET", `/${escapedName(name)}`)).json as {
      versions: Record<string, { dist: Record<string, unknown> }>;
    };
    expect(packument.versions["1.0.0"]?.dist.attestations).toEqual({
      url: `${shim.origin}/-/npm/v1/attestations/${name}@1.0.0`,
      provenance: { predicateType: "https://slsa.dev/provenance/v1" },
    });
    // The registry behind the shim never receives the bundle as a file.
    const stored = registry.packuments.get(name) as { versions: Record<string, unknown> };
    expect(JSON.stringify(stored)).not.toContain("sigstore");
  });

  it("refuses a bundle that names another tarball, and a malformed one", async () => {
    const name = freshName();
    const tarball = Buffer.from("the real tarball");
    expect(
      (
        await call("POST", `/-/stage/package/${escapedName(name)}`, {
          token: maintainer.token,
          body: publishDocument(name, "1.0.0", tarball, {
            provenance: provenanceBundle(Buffer.from("another")),
          }),
        })
      ).status,
    ).toBe(422);
    const malformed = publishDocument(name, "1.0.0", tarball);
    (malformed._attachments as Record<string, unknown>)[`${name}-1.0.0.sigstore`] = {
      data: "{not json",
    };
    expect(
      (
        await call("POST", `/-/stage/package/${escapedName(name)}`, {
          token: maintainer.token,
          body: malformed,
        })
      ).status,
    ).toBe(400);
  });
});

describe("everything else", () => {
  it("applies a deprecation and nothing else, and refuses a write that drops a version", async () => {
    const name = freshName();
    const staged = await stage(name, "1.0.0", maintainer.token);
    await call("POST", `/-/stage/${staged.stageId}/approve`, {
      token: maintainer.token,
      otp: maintainer.otp,
    });
    // npm deprecate reads the package through the shim, sets the message, and writes it all back.
    const read = (await call("GET", `/${escapedName(name)}?write=true`)).json as {
      versions: Record<string, { deprecated?: string; dist: Record<string, unknown> }>;
    };
    const deprecation = structuredClone(read);
    (deprecation.versions[PLACEHOLDER_VERSION] as { deprecated?: string }).deprecated =
      "placeholder";
    (deprecation.versions["1.0.0"] as { dist: Record<string, unknown> }).dist.integrity =
      "sha512-tampered";
    const path = `/${escapedName(name)}`;
    expect((await call("PUT", path, { token: maintainer.token, body: deprecation })).status).toBe(
      401,
    );
    expect(
      (await call("PUT", path, { token: maintainer.token, otp: maintainer.otp, body: deprecation }))
        .status,
    ).toBe(201);
    const stored = registry.packuments.get(name) as {
      versions: Record<string, { deprecated?: string; dist: Record<string, unknown> }>;
    };
    expect(stored.versions[PLACEHOLDER_VERSION]?.deprecated).toBe("placeholder");
    expect(stored.versions["1.0.0"]?.deprecated).toBeUndefined();
    expect(stored.versions["1.0.0"]?.dist.integrity).toBe(integrityOf(staged.tarball));
    expect(String(stored.versions["1.0.0"]?.dist.tarball).startsWith(registry.origin)).toBe(true);

    const { "1.0.0": _dropped, ...remaining } = read.versions;
    expect(
      (
        await call("PUT", path, {
          token: maintainer.token,
          otp: maintainer.otp,
          body: { ...read, versions: remaining },
        })
      ).status,
    ).toBe(403);
    expect(Object.keys(stored.versions)).toContain("1.0.0");
  });

  it("refuses unpublishing and other registry writes", async () => {
    const name = freshName();
    await stage(name, "1.0.0", maintainer.token);
    expect(
      (await call("DELETE", `/${escapedName(name)}/-rev/1`, { token: maintainer.token })).status,
    ).toBe(403);
    expect(
      (await call("PUT", "/-/user/org.couchdb.user:someone", { body: { name: "someone" } })).status,
    ).toBe(403);
  });

  it("requires the maintainer's one-time password for a direct publication", async () => {
    const name = freshName();
    const document = publishDocument(name, "1.0.0", Buffer.from("direct"));
    expect(
      (await call("PUT", `/${escapedName(name)}`, { token: maintainer.token, body: document }))
        .status,
    ).toBe(401);
    expect(
      (
        await call("PUT", `/${escapedName(name)}`, {
          token: maintainer.token,
          otp: maintainer.otp,
          body: document,
        })
      ).status,
    ).toBe(201);
  });

  it("records who made each request", async () => {
    const before = shim.events().length;
    await call("GET", `/${escapedName(freshName())}`);
    await call("GET", "/-/stage", { token: maintainer.token });
    expect(
      shim
        .events()
        .slice(before)
        .map(({ method, caller, status }) => ({ method, caller, status })),
    ).toEqual([
      { method: "GET", caller: "anonymous", status: 404 },
      { method: "GET", caller: "maintainer", status: 200 },
    ]);
  });
});
