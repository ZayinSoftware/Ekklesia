// A fake GitHub for the release tooling's and the installer's tests (ADR 0108 §15). TEST-ONLY.
//
// It serves five hosts, each on its own loopback listener, the way GitHub splits them:
//   api      the REST API (api.github.com)
//   uploads  release asset uploads (uploads.github.com)
//   web      release downloads and Git over HTTP (github.com)
//   objects  the signed, short-lived asset URLs a download redirects to (objects.githubusercontent.com)
//   actions  the Actions OIDC provider and its token endpoint (token.actions.githubusercontent.com)
//
// Tests drive it in-process through its methods, or out of process (cli.ts) through
// `POST <api>/_fake/control/<method>` with the control token. It models who may do what, rulesets
// with their bypass actors, immutable releases, anonymous rate limits, and faults: a status, a
// connection dropped before or after the write, a stale answer, a redirect elsewhere. README.md says
// what it does not model.
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { initBareRepository, refTarget, serveGitHttp } from "./git.ts";
import {
  type Actor,
  actorLabel,
  atLeast,
  type BypassActor,
  type CheckRun,
  GITHUB_ACTIONS_APP,
  GitHubError,
  notFound,
  type PullRequest,
  permissionOf,
  type RefChange,
  type ReleaseAsset,
  type Repository,
  type RepositoryRoleName,
  type RulesetRule,
  recordActivity,
  refViolations,
  type UserAccount,
  type WorkflowRun,
  ZERO_SHA,
} from "./model.ts";
import { type IdTokenClaims, OidcIssuer } from "./oidc.ts";
import {
  handleApi,
  handleDownload,
  handlePage,
  handleUpload,
  type Origins,
  type Reply,
  type RestRequest,
  type RestState,
} from "./rest.ts";

export type { Origins } from "./rest.ts";

export type Role = keyof Origins;
const ROLES: readonly Role[] = ["api", "uploads", "web", "objects", "actions"];

/** GitHub's own host names, and the host each serves: for `FakeGitHubOptions.githubHostNames`. */
export const GITHUB_HOST_NAMES: Readonly<Record<string, Role>> = Object.freeze({
  "api.github.com": "api",
  "uploads.github.com": "uploads",
  "github.com": "web",
  "objects.githubusercontent.com": "objects",
  "release-assets.githubusercontent.com": "objects",
  "token.actions.githubusercontent.com": "actions",
});
const GITHUB_ORIGINS: Origins = Object.freeze({
  api: "https://api.github.com",
  uploads: "https://uploads.github.com",
  web: "https://github.com",
  objects: "https://release-assets.githubusercontent.com",
  actions: "https://token.actions.githubusercontent.com",
});

export type Fault =
  /** Answer with this status and a GitHub-shaped body, without doing anything. */
  | { readonly kind: "status"; readonly status: number; readonly message?: string }
  /** Drop the connection before the request is handled, or after it was (the write happened). */
  | { readonly kind: "interrupt"; readonly when: "before" | "after" }
  /** Answer with the last answer given to the same GET, as a lagging replica would. */
  | { readonly kind: "stale" }
  /** Answer 302 to `location`. */
  | { readonly kind: "redirect"; readonly location: string };

export interface FaultRule {
  readonly role: Role;
  readonly method?: string;
  /** The path, without the query. `*` matches any run of characters, `/` included. */
  readonly path: string;
  /** How many matching requests it applies to (default 1). */
  readonly times?: number;
  readonly fault: Fault;
}

export type FakeEvent =
  | {
      readonly seq: number;
      readonly kind: "request";
      readonly role: Role;
      readonly method: string;
      readonly path: string;
      readonly actor: string;
      readonly status: number;
      readonly fault?: Fault["kind"];
    }
  | {
      readonly seq: number;
      readonly kind: "push";
      readonly repository: string;
      readonly actor: string;
      readonly ref: string;
      readonly oldSha: string;
      readonly newSha: string;
      readonly refused: readonly string[];
    };

export interface RulesetInput {
  readonly name: string;
  /** One of the organization's rulesets that applies to the repository, rather than its own. */
  readonly organization?: boolean;
  readonly target: "branch" | "tag";
  readonly enforcement?: "active" | "disabled" | "evaluate";
  readonly include: readonly string[];
  readonly exclude?: readonly string[];
  readonly rules: readonly RulesetRule[];
  readonly bypassActors?: readonly BypassActor[];
}

export interface JobCredentials {
  readonly token: string;
  readonly runId: number;
  /** ACTIONS_ID_TOKEN_REQUEST_URL: clients append `&audience=...`. */
  readonly idTokenRequestUrl: string;
  /** ACTIONS_ID_TOKEN_REQUEST_TOKEN. */
  readonly idTokenRequestToken: string;
}

export interface FakeGitHubOptions {
  /** Where the bare repositories live; a temporary directory, removed by stop(), when omitted. */
  readonly root?: string;
  /** Serve HTTPS with this key and certificate instead of HTTP. */
  readonly tls?: { readonly key: string | Buffer; readonly cert: string | Buffer };
  /**
   * Serve every host on this one listener instead, under GitHub's own host names, told apart by the
   * request's Host header (`GITHUB_HOST_NAMES`): for a client that reaches GitHub only by its real
   * names, through a name resolution and a CA the test controls (the installer's tests, ADR 0108
   * §15). Needs `tls`, whose certificate must name every one of them.
   */
  readonly githubHostNames?: { readonly address: string; readonly port: number };
}

/** The control methods reachable over `/_fake/control/<method>`. */
const CONTROL_METHODS = [
  "addUser",
  "issueUserToken",
  "addApp",
  "issueAppToken",
  "issueJobCredentials",
  "revokeToken",
  "createRepository",
  "setCollaborator",
  "addRuleset",
  "updateRuleset",
  "removeRuleset",
  "setImmutableReleases",
  "setVisibility",
  "addCheckRun",
  "addWorkflowRun",
  "addPullRequest",
  "closePullRequest",
  "retargetPullRequest",
  "addFault",
  "clearFaults",
  "setAnonymousRateLimit",
  "resetRateLimits",
  "events",
  "clearEvents",
] as const;

const MAX_BODY_BYTES = 300 * 1024 * 1024;
const SIGNED_URL_SECONDS = 300;

function globMatches(pattern: string, value: string): boolean {
  const expression = pattern
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${expression}$`).test(value);
}

function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new GitHubError(413, "Request body too large"));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

export class FakeGitHub {
  readonly #options: FakeGitHubOptions;
  readonly #root: string;
  readonly #ownsRoot: boolean;
  readonly #servers = new Map<Role, Server>();
  /** Plain HTTP on loopback, for the pre-receive hook only, whatever the other hosts serve. */
  #hookServer: Server | undefined;
  #hookUrl = "";
  #origins: Origins | undefined;
  #oidc: OidcIssuer | undefined;
  #nextId = 1000;
  #seq = 0;
  /** The last time a ruleset was stamped with: each change gets a later one, as on GitHub. */
  #rulesetStamp = 0;
  /** The last time anything else was stamped with, in milliseconds: each event gets a later one. */
  #eventStamp = 0;
  /** One workflow id per workflow file, as GitHub gives each workflow. */
  readonly #workflowIds = new Map<string, number>();
  readonly #users = new Map<string, UserAccount>();
  readonly #apps = new Map<string, { slug: string; id: number }>();
  readonly #owners = new Map<string, number>();
  readonly #repositories = new Map<string, Repository>();
  readonly #tokens = new Map<string, Actor>();
  readonly #idTokenRequests = new Map<string, IdTokenClaims>();
  /** Actors of pushes in flight, by the key the pre-receive hook sends back. */
  readonly #pushSessions = new Map<string, Actor>();
  readonly #signedObjects = new Map<string, { asset: ReleaseAsset; expires: number }>();
  readonly #faults: Array<{ rule: FaultRule; remaining: number }> = [];
  readonly #lastAnswers = new Map<string, Reply>();
  readonly #events: FakeEvent[] = [];
  #anonymousLimit = 60;
  #anonymousUsed = 0;
  readonly #authenticatedUsed = new Map<string, number>();
  #rateLimitReset = Math.floor(Date.now() / 1000) + 3600;
  /** Sent by the pre-receive hook; never by a client. */
  readonly #hookKey = randomBytes(24).toString("hex");
  /** Authorizes `/_fake/control/*`. */
  readonly controlToken = randomBytes(24).toString("hex");

  constructor(options: FakeGitHubOptions = {}) {
    this.#options = options;
    this.#ownsRoot = options.root === undefined;
    this.#root = options.root ?? mkdtempSync(path.join(tmpdir(), "fake-github-"));
  }

  get origins(): Origins {
    if (this.#origins === undefined) throw new Error("the fake GitHub is not started");
    return this.#origins;
  }

  /** The OIDC issuer (its JWKS verifies the tokens jobs receive). */
  get oidc(): OidcIssuer {
    if (this.#oidc === undefined) throw new Error("the fake GitHub is not started");
    return this.#oidc;
  }

  async start(): Promise<Origins> {
    const origins: Partial<Record<Role, string>> = {};
    const named = this.#options.githubHostNames;
    if (named !== undefined) {
      const tls = this.#options.tls;
      if (tls === undefined) throw new Error("GitHub's host names need TLS");
      const server = createHttpsServer({ key: tls.key, cert: tls.cert }, (request, response) => {
        const host = (request.headers.host ?? "").replace(/:443$/u, "").toLowerCase();
        const role = Object.hasOwn(GITHUB_HOST_NAMES, host) ? GITHUB_HOST_NAMES[host] : undefined;
        if (role === undefined) {
          response.writeHead(421).end();
          return;
        }
        this.#handle(role, request, response).catch(() => {
          if (!response.headersSent) response.writeHead(500);
          response.end();
        });
      });
      await new Promise<void>((resolve) => server.listen(named.port, named.address, resolve));
      this.#servers.set("api", server);
      Object.assign(origins, GITHUB_ORIGINS);
    }
    for (const role of named === undefined ? ROLES : []) {
      const handler = (request: IncomingMessage, response: ServerResponse) => {
        this.#handle(role, request, response).catch(() => {
          if (!response.headersSent) response.writeHead(500);
          response.end();
        });
      };
      const server =
        this.#options.tls === undefined
          ? createHttpServer(handler)
          : createHttpsServer(
              { key: this.#options.tls.key, cert: this.#options.tls.cert },
              handler,
            );
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address() as AddressInfo;
      origins[role] = `${this.#options.tls === undefined ? "http" : "https"}://127.0.0.1:${port}`;
      this.#servers.set(role, server);
    }
    const hookServer = createHttpServer((request, response) => {
      this.#handleHook(request, response).catch(() => {
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
    });
    await new Promise<void>((resolve) => hookServer.listen(0, "127.0.0.1", resolve));
    this.#hookServer = hookServer;
    this.#hookUrl = `http://127.0.0.1:${(hookServer.address() as AddressInfo).port}/pre-receive`;
    this.#origins = origins as Origins;
    this.#oidc = new OidcIssuer(this.#origins.actions);
    return this.#origins;
  }

  async stop(): Promise<void> {
    const servers = [
      ...this.#servers.values(),
      ...(this.#hookServer === undefined ? [] : [this.#hookServer]),
    ];
    await Promise.all(
      servers.map(
        (server) =>
          new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
          }),
      ),
    );
    this.#servers.clear();
    this.#hookServer = undefined;
    if (this.#ownsRoot) rmSync(this.#root, { recursive: true, force: true });
  }

  // ---- Control: accounts and credentials --------------------------------------------------------

  addUser(
    login: string,
    options: { orgAdmin?: boolean; timeZone?: string } = {},
  ): { login: string; id: number; token: string } {
    if (this.#users.has(login)) throw new Error(`user ${login} exists`);
    const id = this.#nextId++;
    this.#users.set(login, {
      login,
      id,
      orgAdmin: options.orgAdmin === true,
      ...(options.timeZone === undefined ? {} : { timeZone: options.timeZone }),
    });
    return { login, id, token: this.issueUserToken(login) };
  }

  issueUserToken(login: string): string {
    const user = this.#users.get(login);
    if (user === undefined) throw new Error(`no user ${login}`);
    return this.#issue("ghp", { kind: "user", login, id: user.id });
  }

  addApp(slug: string): { slug: string; id: number } {
    if (this.#apps.has(slug)) throw new Error(`app ${slug} exists`);
    const app = { slug, id: this.#nextId++ };
    this.#apps.set(slug, app);
    return app;
  }

  /** An installation token for `slug`, on `repositories` (full names), as the app's installation grants. */
  issueAppToken(
    slug: string,
    grant: { repositories: readonly string[]; contents: "read" | "write" },
  ): string {
    const app = this.#apps.get(slug);
    if (app === undefined) throw new Error(`no app ${slug}`);
    return this.#issue("ghs", {
      kind: "app",
      slug,
      appId: app.id,
      repositories: [...grant.repositories],
      contents: grant.contents,
    });
  }

  /**
   * A workflow job's credentials: its GITHUB_TOKEN and, for a job with `id-token: write`, the OIDC
   * request URL and token. `claims` override the defaults, which describe `release.yml` dispatched on
   * the default branch's tip.
   */
  issueJobCredentials(input: {
    repository: string;
    contents: "read" | "write";
    claims?: Partial<IdTokenClaims>;
  }): JobCredentials {
    const repository = this.#repository(input.repository);
    const runId = this.#nextId++;
    const token = this.#issue("ghs", {
      kind: "job",
      repository: repository.fullName,
      contents: input.contents,
      runId,
    });
    const ref = input.claims?.ref ?? `refs/heads/${repository.defaultBranch}`;
    const sha =
      input.claims?.sha ??
      refTarget(repository.gitDir, `refs/heads/${repository.defaultBranch}`) ??
      ZERO_SHA;
    const workflowRef = `${repository.fullName}/.github/workflows/release.yml@${ref}`;
    const claims: IdTokenClaims = {
      repository: repository.fullName,
      repository_id: String(repository.id),
      repository_owner: repository.owner,
      repository_owner_id: String(repository.ownerId),
      repository_visibility: repository.visibility,
      ref,
      ref_type: "branch",
      sha,
      workflow: "Release",
      workflow_ref: workflowRef,
      workflow_sha: sha,
      job_workflow_ref: workflowRef,
      job_workflow_sha: sha,
      event_name: "workflow_dispatch",
      actor: "maintainer",
      run_id: String(runId),
      run_number: "1",
      run_attempt: "1",
      runner_environment: "github-hosted",
      ...input.claims,
    };
    const idTokenRequestToken = randomBytes(24).toString("hex");
    this.#idTokenRequests.set(idTokenRequestToken, claims);
    return {
      token,
      runId,
      idTokenRequestUrl: `${this.origins.actions}/_apis/oidc/token?api-version=2.0`,
      idTokenRequestToken,
    };
  }

  revokeToken(token: string): void {
    this.#tokens.delete(token);
    this.#idTokenRequests.delete(token);
  }

  #issue(prefix: string, actor: Actor): string {
    const token = `${prefix}_${randomBytes(18).toString("base64url")}`;
    this.#tokens.set(token, actor);
    return token;
  }

  // ---- Control: repositories ---------------------------------------------------------------------

  createRepository(input: {
    owner: string;
    name: string;
    visibility?: "public" | "private";
    defaultBranch?: string;
    immutableReleases?: boolean;
  }): { fullName: string; id: number; ownerId: number; cloneUrl: string } {
    const fullName = `${input.owner}/${input.name}`;
    if (this.#repositories.has(fullName.toLowerCase()))
      throw new Error(`repository ${fullName} exists`);
    let ownerId = this.#owners.get(input.owner);
    if (ownerId === undefined) {
      ownerId = this.#nextId++;
      this.#owners.set(input.owner, ownerId);
    }
    const defaultBranch = input.defaultBranch ?? "main";
    const gitDir = path.join(this.#root, input.owner, `${input.name}.git`);
    initBareRepository(gitDir, defaultBranch);
    const repository: Repository = {
      id: this.#nextId++,
      ownerId,
      owner: input.owner,
      name: input.name,
      fullName,
      visibility: input.visibility ?? "public",
      defaultBranch,
      immutableReleases: input.immutableReleases ?? false,
      collaborators: new Map(),
      rulesets: [],
      checkRuns: [],
      workflowRuns: [],
      pulls: [],
      activity: [],
      issueEvents: new Map(),
      releases: [],
      latestReleaseId: null,
      attestations: [],
      reservedTags: new Set(),
      gitDir,
    };
    this.#repositories.set(fullName.toLowerCase(), repository);
    return {
      fullName,
      id: repository.id,
      ownerId,
      cloneUrl: `${this.origins.web}/${fullName}.git`,
    };
  }

  setCollaborator(repository: string, login: string, role: RepositoryRoleName | null): void {
    const target = this.#repository(repository);
    if (!this.#users.has(login)) throw new Error(`no user ${login}`);
    if (role === null) target.collaborators.delete(login);
    else target.collaborators.set(login, role);
  }

  addRuleset(repository: string, input: RulesetInput): number {
    const id = this.#nextId++;
    const stamp = this.#nextRulesetStamp();
    this.#repository(repository).rulesets.push({
      id,
      name: input.name,
      source_type: input.organization === true ? "Organization" : "Repository",
      target: input.target,
      enforcement: input.enforcement ?? "active",
      conditions: {
        ref_name: { include: [...input.include], exclude: [...(input.exclude ?? [])] },
      },
      rules: [...input.rules],
      bypass_actors: [...(input.bypassActors ?? [])],
      created_at: stamp,
      updated_at: stamp,
    });
    return id;
  }

  /** Changes a ruleset, as an administrator editing it does: what `changes` names, and its `updated_at`. */
  updateRuleset(repository: string, id: number, changes: Partial<RulesetInput>): void {
    const rulesets = this.#repository(repository).rulesets;
    const index = rulesets.findIndex((ruleset) => ruleset.id === id);
    const current = rulesets[index];
    if (current === undefined) throw new Error(`no ruleset ${id}`);
    rulesets[index] = {
      ...current,
      name: changes.name ?? current.name,
      target: changes.target ?? current.target,
      enforcement: changes.enforcement ?? current.enforcement,
      conditions: {
        ref_name: {
          include: [...(changes.include ?? current.conditions.ref_name.include)],
          exclude: [...(changes.exclude ?? current.conditions.ref_name.exclude)],
        },
      },
      rules: [...(changes.rules ?? current.rules)],
      bypass_actors: [...(changes.bypassActors ?? current.bypass_actors)],
      updated_at: this.#nextRulesetStamp(),
    };
  }

  /** A whole second later than the last stamp, so a change always shows in `updated_at`. */
  #nextRulesetStamp(): string {
    this.#rulesetStamp = Math.max(Math.floor(Date.now() / 1000), this.#rulesetStamp + 1);
    return new Date(this.#rulesetStamp * 1000).toISOString().replace(/\.000Z$/u, "Z");
  }

  /**
   * A time strictly later than every earlier one this fake stamped, so the order of pushes, runs
   * and pull request events always shows in their times, however fast a test makes them.
   */
  #nextEventStamp(): string {
    this.#eventStamp = Math.max(Date.now(), this.#eventStamp + 1);
    return new Date(this.#eventStamp).toISOString();
  }

  removeRuleset(repository: string, id: number): void {
    const rulesets = this.#repository(repository).rulesets;
    const index = rulesets.findIndex((ruleset) => ruleset.id === id);
    if (index >= 0) rulesets.splice(index, 1);
  }

  setImmutableReleases(repository: string, enabled: boolean): void {
    this.#repository(repository).immutableReleases = enabled;
  }

  setVisibility(repository: string, visibility: "public" | "private"): void {
    this.#repository(repository).visibility = visibility;
  }

  /** A check run; by default made by the GitHub Actions app, in a new check suite. */
  addCheckRun(
    repository: string,
    input: {
      name: string;
      headSha: string;
      conclusion: string | null;
      status?: CheckRun["status"];
      app?: { id: number; slug: string };
      checkSuiteId?: number;
    },
  ): CheckRun {
    const run: CheckRun = {
      id: this.#nextId++,
      name: input.name,
      head_sha: input.headSha,
      status: input.status ?? "completed",
      conclusion: input.conclusion,
      app: input.app ?? { ...GITHUB_ACTIONS_APP },
      check_suite: { id: input.checkSuiteId ?? this.#nextId++ },
    };
    this.#repository(repository).checkRuns.push(run);
    return run;
  }

  addWorkflowRun(
    repository: string,
    input: {
      name: string;
      path: string;
      event: string;
      headBranch: string;
      headSha: string;
      conclusion: string | null;
      checkSuiteId?: number;
      runAttempt?: number;
    },
  ): WorkflowRun {
    const file = input.path.replace(/@.*$/u, "");
    let workflowId = this.#workflowIds.get(file);
    if (workflowId === undefined) {
      workflowId = this.#nextId++;
      this.#workflowIds.set(file, workflowId);
    }
    const run: WorkflowRun = {
      id: this.#nextId++,
      workflow_id: workflowId,
      name: input.name,
      path: input.path,
      event: input.event,
      head_branch: input.headBranch,
      head_sha: input.headSha,
      check_suite_id: input.checkSuiteId ?? this.#nextId++,
      run_attempt: input.runAttempt ?? 1,
      status: input.conclusion === null ? "in_progress" : "completed",
      conclusion: input.conclusion,
      created_at: this.#nextEventStamp(),
    };
    this.#repository(repository).workflowRuns.push(run);
    return run;
  }

  addPullRequest(
    repository: string,
    input: {
      number?: number;
      title: string;
      headRef: string;
      headSha: string;
      baseRef?: string;
      mergeCommitSha?: string | null;
      merged?: boolean;
      /** Closed without merging. */
      closed?: boolean;
    },
  ): PullRequest {
    const target = this.#repository(repository);
    const created = this.#nextEventStamp();
    const closed = input.merged === true || input.closed === true;
    const pull: PullRequest = {
      number: input.number ?? target.pulls.length + 1,
      title: input.title,
      state: closed ? "closed" : "open",
      merged: input.merged === true,
      merge_commit_sha: input.mergeCommitSha ?? null,
      head: { ref: input.headRef, sha: input.headSha },
      base: { ref: input.baseRef ?? target.defaultBranch },
      created_at: created,
      closed_at: closed ? this.#nextEventStamp() : null,
    };
    target.pulls.push(pull);
    return pull;
  }

  /** Closes an open pull request; with `mergeCommitSha`, as merged into that commit. */
  closePullRequest(repository: string, number: number, mergeCommitSha?: string): void {
    const pull = this.#repository(repository).pulls.find(
      (candidate) => candidate.number === number,
    );
    if (pull === undefined || pull.state !== "open")
      throw new Error(`no open pull request #${number}`);
    pull.state = "closed";
    pull.merged = mergeCommitSha !== undefined;
    pull.merge_commit_sha = mergeCommitSha ?? null;
    pull.closed_at = this.#nextEventStamp();
  }

  /** Changes a pull request's base branch; GitHub records it as a `base_ref_changed` event. */
  retargetPullRequest(repository: string, number: number, baseRef: string): void {
    const target = this.#repository(repository);
    const pull = target.pulls.find((candidate) => candidate.number === number);
    if (pull === undefined) throw new Error(`no pull request #${number}`);
    pull.base = { ref: baseRef };
    const events = target.issueEvents.get(number) ?? [];
    events.push({
      created_at: this.#nextEventStamp(),
      event: "base_ref_changed",
      id: this.#nextId++,
    });
    target.issueEvents.set(number, events);
  }

  /** The live state of a repository, for a test's assertions (in-process only). */
  repositoryState(fullName: string): Repository {
    return this.#repository(fullName);
  }

  #repository(fullName: string): Repository {
    const repository = this.#repositories.get(fullName.toLowerCase());
    if (repository === undefined) throw new Error(`no repository ${fullName}`);
    return repository;
  }

  // ---- Control: faults, rate limits, events ------------------------------------------------------

  addFault(rule: FaultRule): void {
    this.#faults.push({ rule, remaining: rule.times ?? 1 });
  }

  clearFaults(): void {
    this.#faults.length = 0;
  }

  setAnonymousRateLimit(limit: number): void {
    this.#anonymousLimit = limit;
  }

  resetRateLimits(): void {
    this.#anonymousUsed = 0;
    this.#authenticatedUsed.clear();
    this.#rateLimitReset = Math.floor(Date.now() / 1000) + 3600;
  }

  events(): readonly FakeEvent[] {
    return [...this.#events];
  }

  clearEvents(): void {
    this.#events.length = 0;
  }

  // ---- Serving -----------------------------------------------------------------------------------

  #state(): RestState {
    return {
      origins: this.origins,
      users: this.#users,
      repository: (owner, name) => this.#repositories.get(`${owner}/${name}`.toLowerCase()),
      nextId: () => this.#nextId++,
      stamp: () => this.#nextEventStamp(),
      signedAssetUrl: (asset) => {
        const key = randomBytes(24).toString("base64url");
        this.#signedObjects.set(key, { asset, expires: Date.now() + SIGNED_URL_SECONDS * 1000 });
        return `${this.origins.objects}/release-assets/${key}?X-Amz-Expires=${SIGNED_URL_SECONDS}`;
      },
    };
  }

  /** The actor a request's credentials name; undefined for a token the fake never issued. */
  #actorOf(request: IncomingMessage): Actor | undefined {
    const header = request.headers.authorization;
    if (header === undefined || header === "") return { kind: "anonymous" };
    const [scheme, value = ""] = header.split(" ", 2);
    let token = value;
    if (scheme?.toLowerCase() === "basic") {
      const decoded = Buffer.from(value, "base64").toString("utf8");
      const colon = decoded.indexOf(":");
      token = colon < 0 ? decoded : decoded.slice(colon + 1) || decoded.slice(0, colon);
    } else if (scheme?.toLowerCase() !== "bearer" && scheme?.toLowerCase() !== "token") {
      return undefined;
    }
    return this.#tokens.get(token);
  }

  #record(event: Omit<Extract<FakeEvent, { kind: "request" }>, "seq" | "kind">): void {
    this.#events.push({ seq: ++this.#seq, kind: "request", ...event });
  }

  #takeFault(
    role: Role,
    method: string,
    pathname: string,
    only?: Fault["kind"],
  ): Fault | undefined {
    const index = this.#faults.findIndex(
      ({ rule }) =>
        rule.role === role &&
        (rule.method === undefined || rule.method === method) &&
        (only === undefined || rule.fault.kind === only) &&
        globMatches(rule.path, pathname),
    );
    if (index < 0) return undefined;
    const entry = this.#faults[index] as { rule: FaultRule; remaining: number };
    entry.remaining -= 1;
    if (entry.remaining <= 0) this.#faults.splice(index, 1);
    return entry.rule.fault;
  }

  #rateLimitHeaders(actor: Actor): Record<string, string> | GitHubError {
    const label = actorLabel(actor);
    const limit = actor.kind === "anonymous" ? this.#anonymousLimit : 5000;
    const used =
      actor.kind === "anonymous" ? this.#anonymousUsed : (this.#authenticatedUsed.get(label) ?? 0);
    const headers = {
      "x-ratelimit-limit": String(limit),
      "x-ratelimit-remaining": String(Math.max(limit - used - 1, 0)),
      "x-ratelimit-used": String(Math.min(used + 1, limit)),
      "x-ratelimit-reset": String(this.#rateLimitReset),
      "x-ratelimit-resource": "core",
    };
    if (used >= limit) {
      const error = new GitHubError(403, "API rate limit exceeded for 127.0.0.1.");
      Object.assign(error, {
        headers: { ...headers, "x-ratelimit-remaining": "0", "x-ratelimit-used": String(limit) },
      });
      return error;
    }
    if (actor.kind === "anonymous") this.#anonymousUsed += 1;
    else this.#authenticatedUsed.set(label, used + 1);
    return headers;
  }

  async #handle(role: Role, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", this.origins[role]);
    const method = request.method ?? "GET";

    if (role === "api" && url.pathname.startsWith("/_fake/")) {
      await this.#handleControl(url, method, request, response);
      return;
    }
    // The OIDC endpoint has its own request token, and the object host takes no credentials at all.
    const actor: Actor | undefined =
      role === "actions" || role === "objects" ? { kind: "anonymous" } : this.#actorOf(request);
    const label = actor === undefined ? "invalid-token" : actorLabel(actor);

    if (role === "web" && /^\/[^/]+\/[^/]+\.git\//.test(url.pathname)) {
      // Git takes only a redirect fault, so a client's refusal to follow one can be proved.
      const fault = this.#takeFault(role, method, url.pathname, "redirect");
      if (fault?.kind === "redirect") {
        this.#write(response, method, { status: 302, headers: { location: fault.location } });
        this.#record({
          role,
          method,
          path: url.pathname,
          actor: label,
          status: 302,
          fault: "redirect",
        });
        return;
      }
      const status = await this.#serveGit(url, request, response, actor);
      this.#record({ role, method, path: url.pathname, actor: label, status });
      return;
    }

    const fault = this.#takeFault(role, method, url.pathname);
    const send = (reply: Reply) => {
      this.#write(response, method, reply);
      this.#record({
        role,
        method,
        path: url.pathname,
        actor: label,
        status: reply.status,
        ...(fault === undefined ? {} : { fault: fault.kind }),
      });
    };
    if (fault?.kind === "interrupt" && fault.when === "before") {
      request.socket.destroy();
      this.#record({
        role,
        method,
        path: url.pathname,
        actor: label,
        status: 0,
        fault: "interrupt",
      });
      return;
    }
    if (fault?.kind === "status") {
      send(
        errorReply(
          new GitHubError(fault.status, fault.message ?? "Fault injected by the fake GitHub"),
        ),
      );
      return;
    }
    if (fault?.kind === "redirect") {
      send({ status: 302, headers: { location: fault.location } });
      return;
    }

    let reply: Reply;
    let extraHeaders: Record<string, string> = {};
    try {
      if (actor === undefined) throw new GitHubError(401, "Bad credentials");
      if (role === "api") {
        const limit = this.#rateLimitHeaders(actor);
        if (limit instanceof GitHubError) {
          throw limit;
        }
        extraHeaders = limit;
      }
      const body =
        method === "GET" || method === "HEAD" ? Buffer.alloc(0) : await readBody(request);
      const restRequest: RestRequest = { method, url, headers: request.headers, body, actor };
      reply = this.#route(role, restRequest);
    } catch (error) {
      if (!(error instanceof GitHubError)) throw error;
      reply = errorReply(error);
      const headers = (error as GitHubError & { headers?: Record<string, string> }).headers;
      if (headers !== undefined) extraHeaders = headers;
    }
    reply = { ...reply, headers: { ...extraHeaders, ...reply.headers } };

    const cacheKey = `${role} ${method} ${url.pathname}${url.search} ${label}`;
    if (method === "GET" && fault?.kind === "stale") {
      const earlier = this.#lastAnswers.get(cacheKey);
      if (earlier !== undefined) reply = earlier;
    } else if (method === "GET" && reply.status === 200) {
      this.#lastAnswers.set(cacheKey, reply);
    }

    if (fault?.kind === "interrupt" && fault.when === "after") {
      request.socket.destroy();
      this.#record({
        role,
        method,
        path: url.pathname,
        actor: label,
        status: 0,
        fault: "interrupt",
      });
      return;
    }
    send(reply);
  }

  #route(role: Role, request: RestRequest): Reply {
    const state = this.#state();
    switch (role) {
      case "api":
        return handleApi(state, request);
      case "uploads":
        return handleUpload(state, request);
      case "web": {
        const reply = handlePage(state, request) ?? handleDownload(state, request);
        if (reply === undefined) throw notFound();
        return reply;
      }
      case "objects":
        return this.#serveObject(request);
      case "actions":
        return this.#serveActions(request);
    }
  }

  #serveObject(request: RestRequest): Reply {
    // Like the storage behind GitHub's signed URLs: a request that also carries a credential (a client
    // that forwarded its token across the redirect) is refused.
    if (request.headers.authorization !== undefined) {
      return {
        status: 400,
        headers: { "content-type": "application/xml" },
        body: Buffer.from(
          "<Error><Code>InvalidArgument</Code><Message>Only one auth mechanism allowed</Message></Error>",
        ),
      };
    }
    const match = request.url.pathname.match(/^\/release-assets\/([A-Za-z0-9_-]+)$/);
    const entry = match === null ? undefined : this.#signedObjects.get(match[1] as string);
    if (entry === undefined || entry.expires < Date.now()) {
      return {
        status: 403,
        headers: { "content-type": "application/xml" },
        body: Buffer.from("<Error><Code>AccessDenied</Code></Error>"),
      };
    }
    return {
      status: 200,
      headers: {
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename=${entry.asset.name}`,
      },
      body: entry.asset.bytes,
    };
  }

  #serveActions(request: RestRequest): Reply {
    const issuer = this.oidc;
    switch (request.url.pathname) {
      case "/.well-known/openid-configuration":
        return {
          status: 200,
          body: {
            issuer: issuer.issuer,
            jwks_uri: `${issuer.issuer}/.well-known/jwks`,
            subject_types_supported: ["public", "pairwise"],
            response_types_supported: ["id_token"],
            id_token_signing_alg_values_supported: ["RS256"],
            scopes_supported: ["openid"],
          },
        };
      case "/.well-known/jwks":
        return { status: 200, body: issuer.jwks() };
      case "/_apis/oidc/token": {
        const header = request.headers.authorization ?? "";
        const claims = header.startsWith("Bearer ")
          ? this.#idTokenRequests.get(header.slice(7))
          : undefined;
        if (claims === undefined) throw new GitHubError(401, "Unauthorized");
        const audience =
          request.url.searchParams.get("audience") ??
          `https://github.com/${claims.repository_owner}`;
        return { status: 200, body: { count: 1, value: issuer.sign(claims, audience) } };
      }
      default:
        throw notFound();
    }
  }

  /** Git smart HTTP: read needs read access, a push needs write; the pre-receive hook does the rest. */
  async #serveGit(
    url: URL,
    request: IncomingMessage,
    response: ServerResponse,
    actor: Actor | undefined,
  ): Promise<number> {
    const match = url.pathname.match(/^\/([^/]+)\/([^/]+)\.git(\/.*)$/) as RegExpMatchArray;
    const repository = this.#repositories.get(`${match[1]}/${match[2]}`.toLowerCase());
    const pushing =
      url.searchParams.get("service") === "git-receive-pack" ||
      url.pathname.endsWith("/git-receive-pack");
    const challenge = () => {
      response.writeHead(401, {
        "www-authenticate": 'Basic realm="GitHub"',
        "content-type": "text/plain",
      });
      response.end("Authentication required.\n");
      return 401;
    };
    if (actor === undefined) return challenge();
    if (repository === undefined) {
      response.writeHead(404, { "content-type": "text/plain" }).end("Repository not found.\n");
      return 404;
    }
    const permission = permissionOf(repository, actor, this.#users);
    if (!atLeast(permission, "read")) {
      if (actor.kind === "anonymous") return challenge();
      response.writeHead(404, { "content-type": "text/plain" }).end("Repository not found.\n");
      return 404;
    }
    if (pushing && !atLeast(permission, "write")) {
      if (actor.kind === "anonymous") return challenge();
      response.writeHead(403, { "content-type": "text/plain" });
      response.end(`Permission to ${repository.fullName}.git denied to ${actorLabel(actor)}.\n`);
      return 403;
    }
    const session = randomUUID();
    this.#pushSessions.set(session, actor);
    try {
      await serveGitHttp(request, response, {
        projectRoot: this.#root,
        pathInfo: `/${repository.owner}/${repository.name}.git${match[3] as string}`,
        query: url.search.slice(1),
        remoteUser: actor.kind === "anonymous" ? undefined : actorLabel(actor),
        hookEnvironment: {
          FAKE_GITHUB_HOOK_URL: this.#hookUrl,
          FAKE_GITHUB_HOOK_KEY: this.#hookKey,
          FAKE_GITHUB_ACTOR: session,
          FAKE_GITHUB_REPOSITORY: repository.fullName,
        },
      });
    } finally {
      this.#pushSessions.delete(session);
    }
    return response.statusCode;
  }

  /** The pre-receive hook asks whether a push's ref changes are allowed. */
  async #handleHook(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const reply = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body));
    };
    if (request.method !== "POST" || request.headers["x-fake-github-hook-key"] !== this.#hookKey) {
      return reply(403, { message: "Forbidden" });
    }
    let input: { actor?: unknown; repository?: unknown; changes?: unknown };
    try {
      input = JSON.parse((await readBody(request)).toString("utf8")) as typeof input;
    } catch {
      return reply(400, { message: "Problems parsing JSON" });
    }
    const actor = typeof input.actor === "string" ? this.#pushSessions.get(input.actor) : undefined;
    const repository =
      typeof input.repository === "string"
        ? this.#repositories.get(input.repository.toLowerCase())
        : undefined;
    if (actor === undefined || repository === undefined || !Array.isArray(input.changes)) {
      return reply(403, { message: "Forbidden" });
    }
    const refused: Array<{ ref: string; reasons: string[] }> = [];
    for (const change of input.changes as RefChange[]) {
      const reasons = refViolations(repository, actor, change, this.#users);
      this.#events.push({
        seq: ++this.#seq,
        kind: "push",
        repository: repository.fullName,
        actor: actorLabel(actor),
        ref: change.ref,
        oldSha: change.oldSha,
        newSha: change.newSha,
        refused: reasons,
      });
      if (reasons.length > 0) refused.push({ ref: change.ref, reasons });
    }
    // A push is all or nothing: its changes happen, and show in the activity, only when none is refused.
    if (refused.length === 0) {
      for (const change of input.changes as RefChange[]) {
        recordActivity(repository, change, this.#nextId++, this.#nextEventStamp());
      }
    }
    return reply(200, { refused });
  }

  /** `POST <api>/_fake/control/<method>`, a JSON array of arguments, for out-of-process tests. */
  async #handleControl(
    url: URL,
    method: string,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const reply = (status: number, body: unknown) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(body ?? null));
    };
    const control = url.pathname.match(/^\/_fake\/control\/([A-Za-z]+)$/);
    if (method !== "POST" || control === null) return reply(404, { message: "Not Found" });
    if (request.headers.authorization !== `Bearer ${this.controlToken}`)
      return reply(401, { message: "Bad credentials" });
    const name = control[1] as (typeof CONTROL_METHODS)[number];
    if (!CONTROL_METHODS.includes(name)) return reply(404, { message: "Not Found" });
    let args: unknown;
    try {
      const body = await readBody(request);
      args = body.length === 0 ? [] : JSON.parse(body.toString("utf8"));
    } catch {
      return reply(400, { message: "Problems parsing JSON" });
    }
    try {
      const call = this[name] as unknown as (...values: unknown[]) => unknown;
      const result = call.apply(this, Array.isArray(args) ? args : []);
      return reply(200, result);
    } catch (error) {
      return reply(400, {
        message: error instanceof Error ? error.message : "control call failed",
      });
    }
  }

  #write(response: ServerResponse, method: string, reply: Reply): void {
    const headers: Record<string, string> = { ...reply.headers };
    let payload: Buffer | undefined;
    if (Buffer.isBuffer(reply.body)) {
      payload = reply.body;
    } else if (reply.body !== undefined) {
      payload = Buffer.from(JSON.stringify(reply.body));
      headers["content-type"] ??= "application/json; charset=utf-8";
    }
    if (payload !== undefined) headers["content-length"] = String(payload.length);
    response.writeHead(reply.status, headers);
    response.end(method === "HEAD" ? undefined : payload);
  }
}

function errorReply(error: GitHubError): Reply {
  return { status: error.status, body: error.body };
}
