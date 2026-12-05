// npm's staged publishing and trusted publishing, in front of a disposable registry (TEST-ONLY;
// ADR 0108 §15). Verdaccio serves packages but knows nothing of staging, OIDC or provenance, so this
// shim adds what npm's registry does and the release tooling depends on:
//
//   POST   /-/stage/package/<name>                      stage a version (npm stage publish)
//   GET    /-/stage, /-/stage/<id>, /-/stage/<id>/tarball  list, view, download (a maintainer only)
//   POST   /-/stage/<id>/approve, DELETE /-/stage/<id>  approve or reject (a maintainer, with 2FA)
//   POST   /-/npm/v1/oidc/token/exchange/package/<name> trusted publishing: an Actions ID token for
//                                                       a short-lived token on that one package
//   GET    /-/npm/v1/attestations/<name>@<version>      the provenance stored with a version
//
// Everything else is forwarded to the registry: reads as they are, and the writes a caller may make
// (dist-tags, deprecation, a maintainer's direct publication) with the shim's own credential once it
// has allowed them. Unpublishing is refused. The rules are npm's as far as the release tooling relies
// on them; README.md lists what is assumed rather than documented.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { gzipSync } from "node:zlib";
import { verifyIdToken } from "../fake-github/oidc.ts";

export interface TrustedPublisher {
  /** `owner/name`. */
  readonly repository: string;
  /** The workflow file name, as npm takes it: `release.yml`. */
  readonly workflow: string;
  readonly environment?: string;
  /** npm 11.21's "Allow npm dist-tag" (default true). */
  readonly allowDistTag?: boolean;
  /** Direct publishing through OIDC, which the release design never allows (default false). */
  readonly allowPublish?: boolean;
}

export interface PackagePolicy {
  trustedPublisher?: TrustedPublisher;
  /** "Require two-factor authentication and disallow tokens": no granular token may write. */
  disallowTokens: boolean;
}

export type StageStatus = "pending" | "published" | "rejected";

export interface Stage {
  readonly id: string;
  readonly packageName: string;
  readonly version: string;
  readonly tag: string;
  readonly createdAt: string;
  readonly actor: string;
  readonly actorType: "user" | "token" | "oidc";
  readonly shasum: string;
  readonly integrity: string;
  status: StageStatus;
  /** The publish document npm sent, kept until approval. */
  readonly document: Record<string, unknown>;
  readonly tarball: Buffer;
  readonly provenance: Record<string, unknown> | undefined;
}

type Caller =
  | { readonly kind: "anonymous" }
  | { readonly kind: "maintainer"; readonly name: string; readonly otp: string }
  | {
      readonly kind: "granular";
      readonly name: string;
      readonly scope: string;
      readonly expires: number;
    }
  | {
      readonly kind: "oidc";
      readonly packageName: string;
      readonly repository: string;
      readonly expires: number;
    };

export type ShimEvent = {
  readonly seq: number;
  readonly method: string;
  readonly path: string;
  readonly caller: string;
  readonly status: number;
};

export interface NpmStagingShimOptions {
  /** The registry behind the shim (Verdaccio), and a credential that may publish to it. */
  readonly upstream: string;
  readonly upstreamToken: string;
  /** Where Actions ID tokens come from. */
  readonly oidc: { readonly issuer: string; readonly jwksUrl: string };
}

export const PLACEHOLDER_VERSION = "0.0.0-stage";
const EXCHANGE_PATH = /^\/-\/npm\/v1\/oidc\/token\/exchange\/package\/([^/]+)$/;
const PROVENANCE_PREDICATE = "https://slsa.dev/provenance/v1";
const OIDC_TOKEN_SECONDS = 15 * 60;
const MAX_BODY_BYTES = 200 * 1024 * 1024;

type Answer = { status: number; body: unknown; headers?: Record<string, string> };

class Refusal extends Error {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  constructor(status: number, message: string, headers: Record<string, string> = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Refusal(413, "request body too large"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

/** `@scope/name` from a path segment npm escapes as `@scope%2fname`. */
function packageFromPath(segment: string): string {
  return decodeURIComponent(segment);
}

const escapeName = (name: string) => name.replace("/", "%2f");

function otpOf(request: IncomingMessage): string | undefined {
  const otp = request.headers["npm-otp"];
  return typeof otp === "string" ? otp : undefined;
}

function sha512Integrity(bytes: Buffer): string {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

/** The single new version a publish document carries, with its tarball and any provenance bundle. */
function parsePublishDocument(name: string, body: Buffer) {
  let document: Record<string, unknown>;
  try {
    document = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new Refusal(400, "malformed publish document");
  }
  const versions = (document.versions ?? {}) as Record<string, Record<string, unknown>>;
  const names = Object.keys(versions);
  if (document.name !== name || names.length !== 1)
    throw new Refusal(400, "a publish carries exactly one version");
  const version = names[0] as string;
  const manifest = versions[version] as Record<string, unknown>;
  const attachments = (document._attachments ?? {}) as Record<string, { data?: unknown }>;
  const tarballName = `${name}-${version}.tgz`;
  const data = attachments[tarballName]?.data;
  if (typeof data !== "string") throw new Refusal(400, "the tarball is missing");
  const tarball = Buffer.from(data, "base64");
  const dist = (manifest.dist ?? {}) as { integrity?: unknown; shasum?: unknown };
  if (dist.integrity !== sha512Integrity(tarball))
    throw new Refusal(400, "the tarball does not match its integrity");
  const tags = (document["dist-tags"] ?? {}) as Record<string, unknown>;
  const tag = Object.keys(tags).find((candidate) => tags[candidate] === version) ?? "latest";
  const bundleData = attachments[`${name}-${version}.sigstore`]?.data;
  let provenance: Record<string, unknown> | undefined;
  if (typeof bundleData === "string") {
    try {
      provenance = JSON.parse(bundleData) as Record<string, unknown>;
    } catch {
      throw new Refusal(400, "the provenance bundle is malformed");
    }
    if (!provenanceNamesTarball(provenance, tarball)) {
      throw new Refusal(422, "the provenance statement does not name this tarball");
    }
  }
  return {
    document,
    version,
    tag,
    tarball,
    integrity: dist.integrity as string,
    shasum:
      typeof dist.shasum === "string"
        ? dist.shasum
        : createHash("sha1").update(tarball).digest("hex"),
    provenance,
  };
}

/** Whether a Sigstore bundle's in-toto statement names the tarball by its sha512 (as npm checks). */
function provenanceNamesTarball(bundle: Record<string, unknown>, tarball: Buffer): boolean {
  try {
    const envelope = bundle.dsseEnvelope as { payload?: unknown } | undefined;
    if (typeof envelope?.payload !== "string") return false;
    const statement = JSON.parse(Buffer.from(envelope.payload, "base64").toString("utf8")) as {
      subject?: Array<{ digest?: { sha512?: unknown } }>;
    };
    const digest = createHash("sha512").update(tarball).digest("hex");
    return (statement.subject ?? []).some((subject) => subject.digest?.sha512 === digest);
  } catch {
    return false;
  }
}

/** A minimal package that only says it is npm's staging placeholder. */
function placeholderTarball(name: string): Buffer {
  // A gzip'd tar with one file, package/package.json, built without a dependency.
  const manifest = Buffer.from(`${JSON.stringify({ name, version: PLACEHOLDER_VERSION })}\n`);
  const header = Buffer.alloc(512);
  header.write("package/package.json", 0, "utf8");
  header.write("0000644\0", 100);
  header.write("0000000\0", 108);
  header.write("0000000\0", 116);
  header.write(`${manifest.length.toString(8).padStart(11, "0")}\0`, 124);
  header.write("00000000000\0", 136);
  header.write("        ", 148);
  header.write("0", 156);
  header.write("ustar\0", 257);
  header.write("00", 263);
  let checksum = 0;
  for (const byte of header) checksum += byte;
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148);
  const padding = Buffer.alloc((512 - (manifest.length % 512)) % 512);
  return gzipSync(Buffer.concat([header, manifest, padding, Buffer.alloc(1024)]));
}

export class NpmStagingShim {
  readonly #options: NpmStagingShimOptions;
  #server: Server | undefined;
  #origin = "";
  readonly #callers = new Map<string, Caller>();
  readonly #policies = new Map<string, PackagePolicy>();
  readonly #stages = new Map<string, Stage>();
  readonly #attestations = new Map<string, Record<string, unknown>>();
  readonly #failingApprovals = new Set<string>();
  readonly #events: ShimEvent[] = [];
  #seq = 0;

  constructor(options: NpmStagingShimOptions) {
    this.#options = options;
  }

  get origin(): string {
    if (this.#server === undefined) throw new Error("the staging shim is not started");
    return this.#origin;
  }

  async start(): Promise<string> {
    const server = createServer((request, response) => {
      this.#handle(request, response).catch(() => {
        if (!response.headersSent) response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: "internal error" }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    this.#server = server;
    this.#origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return this.#origin;
  }

  async stop(): Promise<void> {
    const server = this.#server;
    if (server === undefined) return;
    this.#server = undefined;
    await new Promise<void>((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  }

  // ---- Control -----------------------------------------------------------------------------------

  /** A maintainer's session token, and the one-time password their approvals must carry. */
  addMaintainer(name: string): { token: string; otp: string } {
    const token = `npm_${randomBytes(18).toString("base64url")}`;
    const otp = String(100000 + (randomBytes(3).readUIntBE(0, 3) % 900000));
    this.#callers.set(token, { kind: "maintainer", name, otp });
    return { token, otp };
  }

  /** A granular "Read and write (stage only)" token for a scope, such as `@ekklesia`. */
  issueStageOnlyToken(name: string, scope: string, lifetimeSeconds = 24 * 60 * 60): string {
    const token = `npm_${randomBytes(18).toString("base64url")}`;
    this.#callers.set(token, {
      kind: "granular",
      name,
      scope,
      expires: Date.now() + lifetimeSeconds * 1000,
    });
    return token;
  }

  revokeToken(token: string): void {
    this.#callers.delete(token);
  }

  setTrustedPublisher(packageName: string, publisher: TrustedPublisher | undefined): void {
    const policy = this.#policy(packageName);
    if (publisher === undefined) delete policy.trustedPublisher;
    else policy.trustedPublisher = publisher;
  }

  /** "Require two-factor authentication and disallow tokens". */
  setDisallowTokens(packageName: string, disallow: boolean): void {
    this.#policy(packageName).disallowTokens = disallow;
  }

  /** Makes the next approval of `stageId` fail without publishing, as one item of a batch can. */
  failApproval(stageId: string): void {
    this.#failingApprovals.add(stageId);
  }

  stages(): readonly Stage[] {
    return [...this.#stages.values()];
  }

  events(): readonly ShimEvent[] {
    return [...this.#events];
  }

  #policy(packageName: string): PackagePolicy {
    let policy = this.#policies.get(packageName);
    if (policy === undefined) {
      policy = { disallowTokens: false };
      this.#policies.set(packageName, policy);
    }
    return policy;
  }

  // ---- Serving -----------------------------------------------------------------------------------

  #caller(request: IncomingMessage): Caller | undefined {
    const header = request.headers.authorization;
    if (header === undefined || header === "") return { kind: "anonymous" };
    if (!header.startsWith("Bearer ")) return undefined;
    const caller = this.#callers.get(header.slice(7));
    if (caller === undefined) return undefined;
    if ((caller.kind === "granular" || caller.kind === "oidc") && caller.expires < Date.now())
      return undefined;
    return caller;
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", this.#origin);
    const method = request.method ?? "GET";
    // The token exchange is authenticated by the ID token it carries as its bearer, not by a caller.
    const exchange = method === "POST" ? url.pathname.match(EXCHANGE_PATH) : null;
    const caller = exchange === null ? this.#caller(request) : ({ kind: "anonymous" } as const);
    const label = caller === undefined ? "invalid-token" : this.#label(caller);
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      const payload = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
      response.writeHead(status, {
        "content-type": Buffer.isBuffer(body) ? "application/octet-stream" : "application/json",
        "content-length": String(payload.length),
        ...headers,
      });
      response.end(payload);
      this.#events.push({ seq: ++this.#seq, method, path: url.pathname, caller: label, status });
    };
    try {
      if (caller === undefined) throw new Refusal(401, "invalid or expired token");
      const answer =
        exchange === null
          ? await this.#route(method, url, request, caller)
          : await this.#exchange(packageFromPath(exchange[1] as string), request);
      send(answer.status, answer.body, answer.headers);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      send(error.status, { error: error.message }, error.headers);
    }
  }

  #label(caller: Caller): string {
    switch (caller.kind) {
      case "anonymous":
        return "anonymous";
      case "maintainer":
        return caller.name;
      case "granular":
        return `${caller.name} (token)`;
      case "oidc":
        return `${caller.repository} (oidc)`;
    }
  }

  async #route(
    method: string,
    url: URL,
    request: IncomingMessage,
    caller: Caller,
  ): Promise<Answer> {
    const path = url.pathname;
    let match = path.match(/^\/-\/stage\/package\/([^/]+)$/);
    if (match !== null && method === "POST") {
      return this.#stage(packageFromPath(match[1] as string), caller, await readBody(request));
    }
    if (path === "/-/stage" && method === "GET") {
      this.#requireMaintainer(caller);
      const filter = url.searchParams.get("package");
      const perPage = Math.min(Number(url.searchParams.get("perPage") ?? "100") || 100, 100);
      const page = Math.max(Number(url.searchParams.get("page") ?? "0") || 0, 0);
      const pending = [...this.#stages.values()].filter(
        (stage) => stage.status === "pending" && (filter === null || stage.packageName === filter),
      );
      return {
        status: 200,
        body: {
          items: pending.slice(page * perPage, (page + 1) * perPage).map(stageJson),
          total: pending.length,
        },
      };
    }
    match = path.match(/^\/-\/stage\/([0-9a-f-]{36})(\/tarball|\/approve)?$/);
    if (match !== null) {
      this.#requireMaintainer(caller);
      const stage = this.#stages.get(match[1] as string);
      if (stage === undefined || stage.status === "rejected")
        throw new Refusal(404, "no such staged version");
      if (method === "GET" && match[2] === undefined)
        return { status: 200, body: stageJson(stage) };
      if (method === "GET" && match[2] === "/tarball") return { status: 200, body: stage.tarball };
      if (method === "POST" && match[2] === "/approve") {
        this.#requireOtp(caller, otpOf(request));
        return this.#approve(stage);
      }
      if (method === "DELETE" && match[2] === undefined) {
        this.#requireOtp(caller, otpOf(request));
        if (stage.status !== "pending")
          throw new Refusal(409, "the staged version is no longer pending");
        stage.status = "rejected";
        return { status: 200, body: { ok: true } };
      }
      throw new Refusal(405, "method not allowed");
    }
    match = path.match(/^\/-\/npm\/v1\/attestations\/(.+)@([^@/]+)$/);
    if (match !== null && method === "GET") {
      const bundle = this.#attestations.get(`${packageFromPath(match[1] as string)}@${match[2]}`);
      if (bundle === undefined) throw new Refusal(404, "no attestations");
      return {
        status: 200,
        body: { attestations: [{ predicateType: PROVENANCE_PREDICATE, bundle }] },
      };
    }
    match = path.match(/^\/-\/package\/([^/]+)\/dist-tags\/([^/]+)$/);
    if (match !== null && (method === "PUT" || method === "DELETE")) {
      this.#requireWrite(caller, packageFromPath(match[1] as string), "dist-tag", otpOf(request));
      return this.#forward(method, url, request, true);
    }
    if (method === "GET" || method === "HEAD") return this.#forward(method, url, request, false);
    match = path.match(/^\/((?:@[^/]+%2[fF])?[^/@%]+)$/);
    if (match !== null && method === "PUT") {
      const name = packageFromPath(match[1] as string);
      return this.#changePackage(name, caller, otpOf(request), await readBody(request));
    }
    // Unpublishing, ownership and account changes are never needed by a release.
    throw new Refusal(403, "this registry write is not allowed");
  }

  #requireMaintainer(caller: Caller): asserts caller is Extract<Caller, { kind: "maintainer" }> {
    if (caller.kind === "anonymous") throw new Refusal(401, "authentication required");
    if (caller.kind !== "maintainer")
      throw new Refusal(403, "only a maintainer signed in to npm may do this");
  }

  /** npm asks for a one-time password with a 401 and `www-authenticate: OTP`. */
  #requireOtp(caller: Caller, otp: string | undefined): void {
    if (caller.kind !== "maintainer")
      throw new Refusal(403, "only a maintainer signed in to npm may do this");
    if (otp !== caller.otp)
      throw new Refusal(401, "one-time password required", { "www-authenticate": "OTP" });
  }

  #requireWrite(
    caller: Caller,
    name: string,
    action: "stage" | "publish" | "deprecate" | "dist-tag",
    otp: string | undefined,
  ): void {
    const policy = this.#policy(name);
    switch (caller.kind) {
      case "anonymous":
        throw new Refusal(401, "authentication required");
      case "maintainer":
        // A maintainer has two-factor authentication for writes; staging defers it to approval.
        if (action !== "stage") this.#requireOtp(caller, otp);
        return;
      case "granular":
        if (policy.disallowTokens) throw new Refusal(403, "this package does not allow tokens");
        if (!name.startsWith(`${caller.scope}/`))
          throw new Refusal(403, "the token does not cover this package");
        if (action === "publish")
          throw new Refusal(403, "a stage-only token cannot publish directly");
        return;
      case "oidc": {
        const publisher = policy.trustedPublisher;
        if (caller.packageName !== name || publisher === undefined) {
          throw new Refusal(403, "the token does not cover this package");
        }
        if (action === "deprecate")
          throw new Refusal(403, "deprecation has no trusted-publishing path");
        if (action === "publish" && publisher.allowPublish !== true) {
          throw new Refusal(403, "this trusted publisher may stage but not publish");
        }
        if (action === "dist-tag" && publisher.allowDistTag === false) {
          throw new Refusal(403, "this trusted publisher may not change dist-tags");
        }
        return;
      }
    }
  }

  async #exchange(name: string, request: IncomingMessage): Promise<Answer> {
    const publisher = this.#policies.get(name)?.trustedPublisher;
    const header = request.headers.authorization ?? "";
    if (publisher === undefined)
      throw new Refusal(404, "no trusted publisher is configured for this package");
    const jwks = (await (await fetch(this.#options.oidc.jwksUrl)).json()) as { keys: [] };
    const claims = header.startsWith("Bearer ")
      ? verifyIdToken(header.slice(7), jwks, {
          issuer: this.#options.oidc.issuer,
          audience: `npm:${new URL(this.#origin).hostname}`,
        })
      : undefined;
    if (claims === undefined) throw new Refusal(401, "the ID token is invalid");
    const workflowRef = typeof claims.workflow_ref === "string" ? claims.workflow_ref : "";
    const workflowPath = workflowRef.slice(0, workflowRef.lastIndexOf("@"));
    const matches =
      claims.repository === publisher.repository &&
      workflowPath === `${publisher.repository}/.github/workflows/${publisher.workflow}` &&
      (publisher.environment === undefined || claims.environment === publisher.environment);
    if (!matches)
      throw new Refusal(403, "the ID token does not match this package's trusted publisher");
    const token = `npm_${randomBytes(18).toString("base64url")}`;
    this.#callers.set(token, {
      kind: "oidc",
      packageName: name,
      repository: publisher.repository,
      expires: Date.now() + OIDC_TOKEN_SECONDS * 1000,
    });
    return { status: 201, body: { token } };
  }

  async #stage(name: string, caller: Caller, body: Buffer): Promise<Answer> {
    // Staging bypasses 2FA (it is deferred to approval), but not who may write.
    this.#requireWrite(caller, name, "stage", undefined);
    const parsed = parsePublishDocument(name, body);
    const packument = await this.#packument(name);
    if (packument?.versions?.[parsed.version] !== undefined) {
      throw new Refusal(
        403,
        `You cannot publish over the previously published versions: ${parsed.version}.`,
      );
    }
    if (
      [...this.#stages.values()].some(
        (stage) =>
          stage.status === "pending" &&
          stage.packageName === name &&
          stage.version === parsed.version,
      )
    ) {
      throw new Refusal(409, `${name}@${parsed.version} is already staged`);
    }
    if (packument === undefined) await this.#publishPlaceholder(name);
    const stage: Stage = {
      id: randomUUID(),
      packageName: name,
      version: parsed.version,
      tag: parsed.tag,
      createdAt: new Date().toISOString(),
      actor: this.#label(caller),
      actorType:
        caller.kind === "maintainer" ? "user" : caller.kind === "granular" ? "token" : "oidc",
      shasum: parsed.shasum,
      integrity: parsed.integrity,
      status: "pending",
      document: parsed.document,
      tarball: parsed.tarball,
      provenance: parsed.provenance,
    };
    this.#stages.set(stage.id, stage);
    return { status: 201, body: { stageId: stage.id } };
  }

  async #approve(stage: Stage): Promise<Answer> {
    if (stage.status !== "pending")
      throw new Refusal(409, "the staged version is no longer pending");
    if (this.#failingApprovals.delete(stage.id)) throw new Refusal(500, "approval failed");
    const attachments = { ...(stage.document._attachments as Record<string, unknown>) };
    delete attachments[`${stage.packageName}-${stage.version}.sigstore`];
    const document = {
      ...stage.document,
      _attachments: attachments,
      "dist-tags": { [stage.tag]: stage.version },
    };
    const response = await fetch(`${this.#options.upstream}/${escapeName(stage.packageName)}`, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${this.#options.upstreamToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(document),
    });
    if (!response.ok) throw new Refusal(502, "the registry refused the publication");
    stage.status = "published";
    if (stage.provenance !== undefined) {
      this.#attestations.set(`${stage.packageName}@${stage.version}`, stage.provenance);
    }
    return { status: 200, body: { ok: true } };
  }

  /**
   * A whole-package write: a direct publication when it adds a version, otherwise a deprecation.
   * A deprecation is applied to the registry's own document, so only the `deprecated` messages
   * change and nothing a caller read through the shim (its tarball URLs, its attestations) is
   * written back. A write that drops a published version is an unpublication, which is refused.
   */
  async #changePackage(
    name: string,
    caller: Caller,
    otp: string | undefined,
    body: Buffer,
  ): Promise<Answer> {
    let incoming: Record<string, { deprecated?: unknown }>;
    try {
      const document = JSON.parse(body.toString("utf8")) as { versions?: unknown };
      if (document.versions === null || typeof document.versions !== "object") throw new Error();
      incoming = document.versions as Record<string, { deprecated?: unknown }>;
    } catch {
      throw new Refusal(400, "malformed package document");
    }
    const packument = await this.#packument(name);
    const published = (packument?.versions ?? {}) as Record<string, Record<string, unknown>>;
    if (Object.keys(incoming).some((version) => published[version] === undefined)) {
      this.#requireWrite(caller, name, "publish", otp);
      return this.#upstreamPut(name, body);
    }
    if (
      packument === undefined ||
      Object.keys(published).some((version) => incoming[version] === undefined)
    ) {
      throw new Refusal(403, "unpublishing is not allowed");
    }
    this.#requireWrite(caller, name, "deprecate", otp);
    for (const [version, manifest] of Object.entries(published)) {
      const message = incoming[version]?.deprecated;
      if (typeof message === "string" && message !== "") manifest.deprecated = message;
      else delete manifest.deprecated;
    }
    return this.#upstreamPut(name, Buffer.from(JSON.stringify(packument)));
  }

  async #upstreamPut(name: string, body: Buffer): Promise<Answer> {
    const response = await fetch(`${this.#options.upstream}/${escapeName(name)}`, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${this.#options.upstreamToken}`,
        "content-type": "application/json",
      },
      body: new Uint8Array(body),
    });
    const bytes: Buffer = Buffer.from(await response.arrayBuffer());
    return {
      status: response.status,
      body: bytes,
      headers: { "content-type": response.headers.get("content-type") ?? "application/json" },
    };
  }

  async #publishPlaceholder(name: string): Promise<void> {
    const tarball = placeholderTarball(name);
    const file = `${name}-${PLACEHOLDER_VERSION}.tgz`;
    const integrity = sha512Integrity(tarball);
    const document = {
      _id: name,
      name,
      "dist-tags": { latest: PLACEHOLDER_VERSION },
      versions: {
        [PLACEHOLDER_VERSION]: {
          _id: `${name}@${PLACEHOLDER_VERSION}`,
          name,
          version: PLACEHOLDER_VERSION,
          // As npm publishes a version: a client installs only a version whose metadata names its
          // tarball, and the registry serves it from its own address.
          dist: {
            integrity,
            shasum: createHash("sha1").update(tarball).digest("hex"),
            tarball: new URL(`${name}/-/${file}`, `${this.#options.upstream}/`).href,
          },
        },
      },
      _attachments: {
        [file]: {
          content_type: "application/octet-stream",
          data: tarball.toString("base64"),
          length: tarball.length,
        },
      },
    };
    const response = await fetch(`${this.#options.upstream}/${escapeName(name)}`, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${this.#options.upstreamToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(document),
    });
    if (!response.ok) throw new Refusal(502, "the registry refused the placeholder");
  }

  async #packument(name: string): Promise<{ versions?: Record<string, unknown> } | undefined> {
    const response = await fetch(`${this.#options.upstream}/${escapeName(name)}`, {
      headers: {
        authorization: `Bearer ${this.#options.upstreamToken}`,
        accept: "application/json",
      },
    });
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Refusal(502, "the registry could not be read");
    return (await response.json()) as { versions?: Record<string, unknown> };
  }

  /**
   * Forwards a request to the registry: a read as the caller made it (without credentials), a write
   * with the shim's credential. A packument gains `dist.attestations` for versions with provenance.
   */
  async #forward(
    method: string,
    url: URL,
    request: IncomingMessage,
    write: boolean,
    body?: Buffer,
  ): Promise<Answer> {
    const headers: Record<string, string> = {};
    for (const name of ["accept", "content-type", "npm-command", "user-agent"]) {
      const value = request.headers[name];
      if (typeof value === "string") headers[name] = value;
    }
    if (write) headers.authorization = `Bearer ${this.#options.upstreamToken}`;
    const payload = write ? (body ?? (await readBody(request))) : undefined;
    const init: RequestInit = { method, headers, redirect: "manual" };
    if (payload !== undefined && payload.length > 0) init.body = payload;
    const upstream = await fetch(`${this.#options.upstream}${url.pathname}${url.search}`, init);
    let bytes: Buffer = Buffer.from(await upstream.arrayBuffer());
    const contentType = upstream.headers.get("content-type") ?? "application/octet-stream";
    if (!write && upstream.ok && contentType.includes("json")) bytes = this.#decorate(bytes);
    return { status: upstream.status, body: bytes, headers: { "content-type": contentType } };
  }

  /**
   * Makes a packument read through the shim look like npm's: tarball URLs name the shim rather than
   * the registry behind it, and versions with provenance gain `dist.attestations`.
   */
  #decorate(bytes: Buffer): Buffer {
    let document: { name?: unknown; versions?: Record<string, { dist?: Record<string, unknown> }> };
    try {
      document = JSON.parse(bytes.toString("utf8")) as typeof document;
    } catch {
      return bytes;
    }
    if (
      typeof document.name !== "string" ||
      document.versions === null ||
      typeof document.versions !== "object"
    ) {
      return bytes;
    }
    const upstream = new URL(this.#options.upstream).origin;
    for (const [version, manifest] of Object.entries(document.versions)) {
      const dist = { ...manifest.dist };
      if (typeof dist.tarball === "string" && dist.tarball.startsWith(`${upstream}/`)) {
        dist.tarball = `${this.#origin}${dist.tarball.slice(upstream.length)}`;
      }
      if (this.#attestations.has(`${document.name}@${version}`)) {
        dist.attestations = {
          url: `${this.#origin}/-/npm/v1/attestations/${document.name}@${version}`,
          provenance: { predicateType: PROVENANCE_PREDICATE },
        };
      }
      manifest.dist = dist;
    }
    return Buffer.from(JSON.stringify(document));
  }
}

function stageJson(stage: Stage) {
  return {
    id: stage.id,
    packageName: stage.packageName,
    version: stage.version,
    tag: stage.tag,
    createdAt: stage.createdAt,
    actor: stage.actor,
    actorType: stage.actorType,
    shasum: stage.shasum,
    integrity: stage.integrity,
    status: stage.status,
  };
}
