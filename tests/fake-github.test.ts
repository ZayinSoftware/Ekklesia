// The fake GitHub (scripts/lib/fake-github, ADR 0108 §15) behaves like GitHub where the release
// tooling and the installer depend on it: access, rulesets with their bypass actors, Git pushes,
// releases and their immutability, downloads, faults, rate limits and the Actions OIDC provider.
// Every later release test builds on these behaviours, so each is proven here against real Git and
// real HTTP.
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GITHUB_ACTIONS_APP, REPOSITORY_ROLE_IDS } from "../scripts/lib/fake-github/model.ts";
import { verifyIdToken } from "../scripts/lib/fake-github/oidc.ts";
import { FakeGitHub } from "../scripts/lib/fake-github/server.ts";

const execFileAsync = promisify(execFile);
const OWNER = "example-org";

let github: FakeGitHub;
let work: string;
const tokens: Record<"owner" | "maintainer" | "writer" | "reader" | "outsider", string> = {
  owner: "",
  maintainer: "",
  writer: "",
  reader: "",
  outsider: "",
};
let releaseApp: { slug: string; id: number };

function gitEnvironment(): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
  };
  for (const name of [
    "http_proxy",
    "https_proxy",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "all_proxy",
  ]) {
    delete environment[name];
  }
  return environment;
}

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", [...args], { cwd, env: gitEnvironment() });
  return stdout.trim();
}

/** Git's outcome without throwing: its exit and everything it printed. */
async function gitResult(
  cwd: string,
  args: readonly string[],
): Promise<{ ok: boolean; output: string }> {
  try {
    const { stdout, stderr } = await execFileAsync("git", [...args], {
      cwd,
      env: gitEnvironment(),
    });
    return { ok: true, output: `${stdout}${stderr}` };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string };
    return { ok: false, output: `${failure.stdout ?? ""}${failure.stderr ?? ""}` };
  }
}

function remote(fullName: string, token: string): string {
  const url = new URL(`${github.origins.web}/${fullName}.git`);
  url.username = "x-access-token";
  url.password = token;
  return url.toString();
}

interface CallOptions {
  readonly token?: string;
  readonly body?: unknown;
  readonly headers?: Record<string, string>;
  readonly origin?: string;
}

async function call(method: string, pathname: string, options: CallOptions = {}) {
  const headers: Record<string, string> = { ...options.headers };
  if (options.token !== undefined) headers.authorization = `Bearer ${options.token}`;
  const init: RequestInit = { method, headers, redirect: "manual" };
  if (options.body !== undefined) {
    if (Buffer.isBuffer(options.body)) {
      init.body = options.body;
    } else {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(options.body);
    }
  }
  const response = await fetch(`${options.origin ?? github.origins.api}${pathname}`, init);
  const bytes = Buffer.from(await response.arrayBuffer());
  let json: unknown;
  try {
    json = JSON.parse(bytes.toString("utf8"));
  } catch {
    json = undefined;
  }
  // biome-ignore lint/suspicious/noExplicitAny: test reads of GitHub-shaped JSON
  return { status: response.status, headers: response.headers, json: json as any, bytes };
}

/** A repository whose `main` holds one commit, pushed over HTTP by the organization owner. */
async function seedRepository(name: string, options: { immutableReleases?: boolean } = {}) {
  const created = github.createRepository({
    owner: OWNER,
    name,
    immutableReleases: options.immutableReleases ?? false,
  });
  github.setCollaborator(created.fullName, "maintainer", "admin");
  github.setCollaborator(created.fullName, "writer", "write");
  github.setCollaborator(created.fullName, "reader", "read");
  const checkout = path.join(work, name);
  await git(work, ["init", "--quiet", "--initial-branch=main", checkout]);
  await writeFile(path.join(checkout, "README.md"), `# ${name}\n`);
  await git(checkout, ["add", "README.md"]);
  await git(checkout, ["commit", "--quiet", "-m", "first"]);
  await git(checkout, ["push", "--quiet", remote(created.fullName, tokens.owner), "main"]);
  const base = await git(checkout, ["rev-parse", "HEAD"]);
  return { ...created, checkout, base };
}

async function commit(checkout: string, file: string, message: string): Promise<string> {
  await writeFile(path.join(checkout, file), `${message}\n`);
  await git(checkout, ["add", file]);
  await git(checkout, ["commit", "--quiet", "-m", message]);
  return git(checkout, ["rev-parse", "HEAD"]);
}

beforeAll(async () => {
  work = await mkdtemp(path.join(tmpdir(), "fake-github-test-"));
  github = new FakeGitHub();
  await github.start();
  tokens.owner = github.addUser("owner", { orgAdmin: true }).token;
  tokens.maintainer = github.addUser("maintainer").token;
  tokens.writer = github.addUser("writer").token;
  tokens.reader = github.addUser("reader").token;
  tokens.outsider = github.addUser("outsider").token;
  releaseApp = github.addApp("example-release");
});

afterAll(async () => {
  await github?.stop();
  if (work !== undefined) await rm(work, { recursive: true, force: true });
});

describe("access", () => {
  it("reads a public repository anonymously and reports a caller's permissions", async () => {
    const repository = await seedRepository("access");
    const anonymous = await call("GET", `/repos/${repository.fullName}`);
    expect(anonymous.status).toBe(200);
    expect(anonymous.json).toMatchObject({
      id: repository.id,
      owner: { id: repository.ownerId },
      default_branch: "main",
    });
    expect(anonymous.json.permissions).toBeUndefined();
    const writer = await call("GET", `/repos/${repository.fullName}`, { token: tokens.writer });
    expect(writer.json.permissions).toMatchObject({ push: true, admin: false, pull: true });
  });

  it("hides a private repository and refuses writes the way GitHub does", async () => {
    const repository = await seedRepository("private-access");
    github.setVisibility(repository.fullName, "private");
    expect((await call("GET", `/repos/${repository.fullName}`)).status).toBe(404);
    expect(
      (await call("GET", `/repos/${repository.fullName}`, { token: tokens.outsider })).status,
    ).toBe(404);
    github.setVisibility(repository.fullName, "public");

    const release = { tag_name: "v1.0.0", draft: true };
    expect(
      (await call("POST", `/repos/${repository.fullName}/releases`, { body: release })).status,
    ).toBe(401);
    expect(
      (
        await call("POST", `/repos/${repository.fullName}/releases`, {
          token: tokens.reader,
          body: release,
        })
      ).status,
    ).toBe(404);
    const readJob = github.issueJobCredentials({
      repository: repository.fullName,
      contents: "read",
    });
    const refused = await call("POST", `/repos/${repository.fullName}/releases`, {
      token: readJob.token,
      body: release,
    });
    expect(refused.status).toBe(403);
    expect(
      (await call("GET", `/repos/${repository.fullName}`, { token: "ghp_never-issued" })).status,
    ).toBe(401);
  });
});

describe("rulesets", () => {
  it("adds rulesets up: a bypass in one does not lift another, until the other excludes the ref", async () => {
    const repository = await seedRepository("rulesets");
    const allTags = github.addRuleset(repository.fullName, {
      name: "tags: administrators only",
      target: "tag",
      include: ["~ALL"],
      rules: [{ type: "creation" }, { type: "update" }, { type: "deletion" }],
      bypassActors: [
        {
          actor_type: "RepositoryRole",
          actor_id: REPOSITORY_ROLE_IDS.admin,
          bypass_mode: "always",
        },
      ],
    });
    github.addRuleset(repository.fullName, {
      name: "release tags: created by the release App only",
      target: "tag",
      include: ["refs/tags/v*"],
      rules: [{ type: "creation" }],
      bypassActors: [{ actor_type: "Integration", actor_id: releaseApp.id, bypass_mode: "always" }],
    });
    github.addRuleset(repository.fullName, {
      name: "release tags never move",
      target: "tag",
      include: ["refs/tags/v*"],
      rules: [{ type: "update" }, { type: "deletion" }],
      bypassActors: [],
    });
    const appToken = github.issueAppToken(releaseApp.slug, {
      repositories: [repository.fullName],
      contents: "write",
    });
    const create = (token: string, tag: string) =>
      call("POST", `/repos/${repository.fullName}/git/refs`, {
        token,
        body: { ref: `refs/tags/${tag}`, sha: repository.base },
      });

    const blocked = await create(appToken, "v1.0.0");
    expect(blocked.status).toBe(422);
    expect(blocked.json.message).toMatch(/^Repository rule violations found/);

    // The administrators' rule still applies to the App, and the release rule to administrators.
    expect((await create(tokens.maintainer, "v1.0.0")).status).toBe(422);
    expect((await create(tokens.writer, "v1.0.0")).status).toBe(422);
    const job = github.issueJobCredentials({ repository: repository.fullName, contents: "write" });
    expect((await create(job.token, "v1.0.0")).status).toBe(422);

    github.removeRuleset(repository.fullName, allTags);
    github.addRuleset(repository.fullName, {
      name: "tags: administrators only, except release tags",
      target: "tag",
      include: ["~ALL"],
      exclude: ["refs/tags/v*"],
      rules: [{ type: "creation" }],
      bypassActors: [
        {
          actor_type: "RepositoryRole",
          actor_id: REPOSITORY_ROLE_IDS.admin,
          bypass_mode: "always",
        },
      ],
    });
    expect((await create(appToken, "v1.0.0")).status).toBe(201);
    expect((await create(tokens.writer, "v1.0.1")).status).toBe(422);
    expect((await create(tokens.maintainer, "other-tag")).status).toBe(201);

    // Nobody may move or delete a release tag, the App included.
    const moved = await call("DELETE", `/repos/${repository.fullName}/git/refs/tags/v1.0.0`, {
      token: appToken,
    });
    expect(moved.status).toBe(422);
  });

  it("reports the rules on a branch, and shows bypass actors only to administrators", async () => {
    const repository = await seedRepository("branch-rules");
    const id = github.addRuleset(repository.fullName, {
      name: "main",
      target: "branch",
      include: ["~DEFAULT_BRANCH"],
      rules: [
        { type: "pull_request", parameters: { required_approving_review_count: 1 } },
        {
          type: "required_status_checks",
          parameters: {
            required_status_checks: [{ context: "verify", integration_id: GITHUB_ACTIONS_APP.id }],
          },
        },
        { type: "non_fast_forward" },
      ],
      bypassActors: [{ actor_type: "OrganizationAdmin", actor_id: null, bypass_mode: "always" }],
    });
    const rules = await call("GET", `/repos/${repository.fullName}/rules/branches/main`);
    expect(rules.json.map((rule: { type: string }) => rule.type)).toEqual([
      "pull_request",
      "required_status_checks",
      "non_fast_forward",
    ]);
    expect(rules.json[1]).toMatchObject({
      ruleset_id: id,
      parameters: { required_status_checks: [{ integration_id: 15368 }] },
    });
    expect(
      (await call("GET", `/repos/${repository.fullName}/rules/branches/feature`)).json,
    ).toEqual([]);

    const asWriter = await call("GET", `/repos/${repository.fullName}/rulesets/${id}`, {
      token: tokens.writer,
    });
    expect(asWriter.json.bypass_actors).toBeUndefined();
    expect(asWriter.json.current_user_can_bypass).toBe("never");
    const asOwner = await call("GET", `/repos/${repository.fullName}/rulesets/${id}`, {
      token: tokens.owner,
    });
    expect(asOwner.json.bypass_actors).toHaveLength(1);
    expect(asOwner.json.current_user_can_bypass).toBe("always");
  });

  it("moves a ruleset's updated_at on with every change, its bypass list included", async () => {
    const repository = await seedRepository("ruleset-changes");
    const id = github.addRuleset(repository.fullName, {
      name: "kept copies: created by the release App",
      target: "branch",
      include: ["refs/heads/kept/*"],
      rules: [{ type: "creation" }],
      bypassActors: [{ actor_type: "Integration", actor_id: releaseApp.id, bypass_mode: "always" }],
    });
    const read = async () =>
      (
        await call("GET", `/repos/${repository.fullName}/rulesets/${id}`, {
          token: tokens.owner,
        })
      ).json as { created_at: string; updated_at: string; bypass_actors: unknown[] };
    const made = await read();
    expect(made.updated_at).toBe(made.created_at);
    expect(Number.isNaN(Date.parse(made.updated_at))).toBe(false);
    const listed = await call("GET", `/repos/${repository.fullName}/rulesets`, {
      token: tokens.owner,
    });
    expect(listed.json).toContainEqual(
      expect.objectContaining({ id, updated_at: made.updated_at }),
    );

    github.updateRuleset(repository.fullName, id, {
      bypassActors: [
        { actor_type: "Integration", actor_id: releaseApp.id, bypass_mode: "always" },
        { actor_type: "OrganizationAdmin", actor_id: null, bypass_mode: "always" },
      ],
    });
    const changed = await read();
    expect(changed.bypass_actors).toHaveLength(2);
    expect(changed.created_at).toBe(made.created_at);
    expect(Date.parse(changed.updated_at)).toBeGreaterThan(Date.parse(made.updated_at));
    // Whoever reads it is told when it last changed, though only an administrator sees how.
    const asWriter = await call("GET", `/repos/${repository.fullName}/rulesets/${id}`, {
      token: tokens.writer,
    });
    expect(asWriter.json.updated_at).toBe(changed.updated_at);
    expect(asWriter.json.bypass_actors).toBeUndefined();
  });

  it("writes a ruleset's times in the reader's time zone: the Time-Zone header, the user's own, else UTC", async () => {
    const repository = await seedRepository("ruleset-time-zones");
    const id = github.addRuleset(repository.fullName, {
      name: "kept copies: never moved",
      target: "branch",
      include: ["refs/heads/kept/*"],
      rules: [{ type: "update" }],
    });
    const inChicago = github.addUser("in-chicago", { timeZone: "America/Chicago" }).token;
    github.setCollaborator(repository.fullName, "in-chicago", "read");
    const read = async (token: string | undefined, headers: Record<string, string> = {}) => {
      const shown = (
        await call("GET", `/repos/${repository.fullName}/rulesets/${id}`, {
          headers,
          ...(token === undefined ? {} : { token }),
        })
      ).json as { created_at: string; updated_at: string };
      const listed = (
        (
          await call("GET", `/repos/${repository.fullName}/rulesets`, {
            headers,
            ...(token === undefined ? {} : { token }),
          })
        ).json as { id: number; updated_at: string }[]
      ).find((entry) => entry.id === id);
      expect(listed?.updated_at).toBe(shown.updated_at);
      return shown.updated_at;
    };
    const inUtc = await read(tokens.writer);
    expect(inUtc).toMatch(/Z$/u);
    const appToken = github.issueAppToken(releaseApp.slug, {
      repositories: [repository.fullName],
      contents: "write",
    });
    expect(await read(appToken)).toBe(inUtc);
    expect(await read(undefined)).toBe(inUtc);
    // One moment, three ways of writing it.
    const local = await read(inChicago);
    expect(local).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}-0[56]:00$/u);
    expect(Date.parse(local)).toBe(Date.parse(inUtc));
    const asked = await read(tokens.writer, { "Time-Zone": "Asia/Kolkata" });
    expect(asked).toMatch(/\+05:30$/u);
    expect(Date.parse(asked)).toBe(Date.parse(inUtc));
    expect(await read(inChicago, { "Time-Zone": "Asia/Kolkata" })).toBe(asked);
  });

  it("refuses a Git push that a ruleset forbids, with GitHub's GH013 refusal, and moves nothing", async () => {
    const repository = await seedRepository("push-rules");
    github.addRuleset(repository.fullName, {
      name: "main",
      target: "branch",
      include: ["~DEFAULT_BRANCH"],
      rules: [{ type: "pull_request" }],
      bypassActors: [],
    });
    github.addRuleset(repository.fullName, {
      name: "release branches",
      target: "branch",
      include: ["refs/heads/release/v*"],
      rules: [{ type: "creation" }],
      bypassActors: [{ actor_type: "Integration", actor_id: releaseApp.id, bypass_mode: "always" }],
    });
    const next = await commit(repository.checkout, "change.txt", "second");
    const pushed = await gitResult(repository.checkout, [
      "push",
      remote(repository.fullName, tokens.writer),
      "main",
    ]);
    expect(pushed.ok).toBe(false);
    expect(pushed.output).toContain("GH013: Repository rule violations found for refs/heads/main.");
    expect(pushed.output).toContain("pre-receive hook declined");

    const releaseBranch = await gitResult(repository.checkout, [
      "push",
      remote(repository.fullName, tokens.writer),
      `${next}:refs/heads/release/v1.0.0`,
    ]);
    expect(releaseBranch.ok).toBe(false);
    const appToken = github.issueAppToken(releaseApp.slug, {
      repositories: [repository.fullName],
      contents: "write",
    });
    const byApp = await gitResult(repository.checkout, [
      "push",
      remote(repository.fullName, appToken),
      `${next}:refs/heads/release/v1.0.0`,
    ]);
    expect(byApp.ok).toBe(true);

    const main = await call("GET", `/repos/${repository.fullName}/git/ref/heads/main`);
    expect(main.json.object.sha).toBe(repository.base);
    const refusals = github
      .events()
      .filter((event) => event.kind === "push" && event.refused.length > 0);
    expect(refusals.map((event) => event.kind === "push" && event.ref)).toEqual(
      expect.arrayContaining(["refs/heads/main", "refs/heads/release/v1.0.0"]),
    );
  });

  it("refuses a push without write access before Git runs", async () => {
    const repository = await seedRepository("push-access");
    await commit(repository.checkout, "change.txt", "second");
    const pushed = await gitResult(repository.checkout, [
      "push",
      remote(repository.fullName, tokens.reader),
      "main",
    ]);
    expect(pushed.ok).toBe(false);
    expect(pushed.output).toMatch(/403|denied/);
  });
});

describe("Git database", () => {
  it("creates an annotated tag object and reads commits", async () => {
    const repository = await seedRepository("git-database");
    const tag = await call("POST", `/repos/${repository.fullName}/git/tags`, {
      token: tokens.maintainer,
      body: { tag: "v2.0.0", message: "Release 2.0.0\n", object: repository.base, type: "commit" },
    });
    expect(tag.status).toBe(201);
    const ref = await call("POST", `/repos/${repository.fullName}/git/refs`, {
      token: tokens.maintainer,
      body: { ref: "refs/tags/v2.0.0", sha: tag.json.sha },
    });
    expect(ref.json.object.type).toBe("tag");
    const read = await call("GET", `/repos/${repository.fullName}/git/tags/${tag.json.sha}`);
    expect(read.json).toMatchObject({
      tag: "v2.0.0",
      object: { sha: repository.base, type: "commit" },
    });

    const child = await commit(repository.checkout, "two.txt", "second");
    await git(repository.checkout, [
      "push",
      "--quiet",
      remote(repository.fullName, tokens.owner),
      "main",
    ]);
    const commitJson = await call("GET", `/repos/${repository.fullName}/git/commits/${child}`);
    expect(commitJson.json.parents).toEqual([{ sha: repository.base }]);

    const matching = await call("GET", `/repos/${repository.fullName}/git/matching-refs/tags/v2`);
    expect(matching.json.map((entry: { ref: string }) => entry.ref)).toEqual(["refs/tags/v2.0.0"]);
    const notFastForward = await call(
      "PATCH",
      `/repos/${repository.fullName}/git/refs/heads/main`,
      {
        token: tokens.owner,
        body: { sha: repository.base },
      },
    );
    expect(notFastForward.status).toBe(422);
    expect(
      (
        await call("POST", `/repos/${repository.fullName}/git/refs`, {
          token: tokens.owner,
          body: { ref: "refs/tags/v2.0.0", sha: child },
        })
      ).status,
    ).toBe(422);
  });
});

describe("releases", () => {
  async function draftWithAsset(fullName: string, token: string, tag: string) {
    const draft = await call("POST", `/repos/${fullName}/releases`, {
      token,
      body: { tag_name: tag, target_commitish: "main", name: tag, draft: true },
    });
    expect(draft.status).toBe(201);
    const uploadPath = new URL(draft.json.upload_url.replace("{?name,label}", "")).pathname;
    const uploaded = await call("POST", `${uploadPath}?name=manifest.json`, {
      token,
      origin: github.origins.uploads,
      body: Buffer.from('{"version":"1.0.0"}'),
      headers: { "content-type": "application/json" },
    });
    expect(uploaded.status).toBe(201);
    return { draft: draft.json, asset: uploaded.json };
  }

  it("keeps drafts from readers and from tag lookups, and publishes by creating the tag through the rules", async () => {
    const repository = await seedRepository("releases", { immutableReleases: true });
    github.addRuleset(repository.fullName, {
      name: "release tags: created by the release App only",
      target: "tag",
      include: ["refs/tags/v*"],
      rules: [{ type: "creation" }],
      bypassActors: [{ actor_type: "Integration", actor_id: releaseApp.id, bypass_mode: "always" }],
    });
    const appToken = github.issueAppToken(releaseApp.slug, {
      repositories: [repository.fullName],
      contents: "write",
    });
    const { draft, asset } = await draftWithAsset(repository.fullName, appToken, "v1.0.0");
    expect(asset.digest).toBe(
      `sha256:${createHash("sha256").update('{"version":"1.0.0"}').digest("hex")}`,
    );

    expect((await call("GET", `/repos/${repository.fullName}/releases/${draft.id}`)).status).toBe(
      404,
    );
    expect(
      (await call("GET", `/repos/${repository.fullName}/releases/tags/v1.0.0`, { token: appToken }))
        .status,
    ).toBe(404);
    expect((await call("GET", `/repos/${repository.fullName}/releases`)).json).toEqual([]);

    // A writer may publish the draft, but the tag it would create is the App's alone.
    const byWriter = await call("PATCH", `/repos/${repository.fullName}/releases/${draft.id}`, {
      token: tokens.writer,
      body: { draft: false },
    });
    expect(byWriter.status).toBe(422);
    expect(
      (await call("GET", `/repos/${repository.fullName}/releases/${draft.id}`, { token: appToken }))
        .json.draft,
    ).toBe(true);

    const published = await call("PATCH", `/repos/${repository.fullName}/releases/${draft.id}`, {
      token: appToken,
      body: { draft: false },
    });
    expect(published.status).toBe(200);
    expect(published.json).toMatchObject({ draft: false, immutable: true, tag_name: "v1.0.0" });
    const byTag = await call("GET", `/repos/${repository.fullName}/releases/tags/v1.0.0`);
    expect(byTag.json.assets[0]).toMatchObject({
      name: "manifest.json",
      digest: asset.digest,
      state: "uploaded",
    });
    expect((await call("GET", `/repos/${repository.fullName}/releases/latest`)).json.id).toBe(
      draft.id,
    );
    expect(
      (await call("GET", `/repos/${repository.fullName}/git/ref/tags/v1.0.0`)).json.object.sha,
    ).toBe(repository.base);
  });

  it("locks an immutable release's assets and tag, and reserves its tag after deletion", async () => {
    const repository = await seedRepository("immutable", { immutableReleases: true });
    const { draft, asset } = await draftWithAsset(repository.fullName, tokens.maintainer, "v1.0.0");
    await call("PATCH", `/repos/${repository.fullName}/releases/${draft.id}`, {
      token: tokens.maintainer,
      body: { draft: false },
    });

    const uploadPath = `/repos/${repository.fullName}/releases/${draft.id}/assets?name=extra.txt`;
    expect(
      (
        await call("POST", uploadPath, {
          token: tokens.maintainer,
          origin: github.origins.uploads,
          body: Buffer.from("x"),
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await call("DELETE", `/repos/${repository.fullName}/releases/assets/${asset.id}`, {
          token: tokens.maintainer,
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await call("PATCH", `/repos/${repository.fullName}/releases/${draft.id}`, {
          token: tokens.maintainer,
          body: { tag_name: "v9.9.9" },
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await call("PATCH", `/repos/${repository.fullName}/releases/${draft.id}`, {
          token: tokens.maintainer,
          body: { draft: true },
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await call("DELETE", `/repos/${repository.fullName}/git/refs/tags/v1.0.0`, {
          token: tokens.owner,
        })
      ).status,
    ).toBe(422);
    // Notes and the pre-release flag stay editable by any writer.
    const notes = await call("PATCH", `/repos/${repository.fullName}/releases/${draft.id}`, {
      token: tokens.writer,
      body: { body: "edited", prerelease: true },
    });
    expect(notes.json).toMatchObject({ body: "edited", prerelease: true, immutable: true });

    // A second release for a published tag is refused; deleting the immutable one reserves the name.
    expect(
      (
        await call("POST", `/repos/${repository.fullName}/releases`, {
          token: tokens.maintainer,
          body: { tag_name: "v1.0.0" },
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await call("DELETE", `/repos/${repository.fullName}/releases/${draft.id}`, {
          token: tokens.writer,
        })
      ).status,
    ).toBe(204);
    expect((await call("GET", `/repos/${repository.fullName}/git/ref/tags/v1.0.0`)).status).toBe(
      200,
    );
    expect(
      (
        await call("POST", `/repos/${repository.fullName}/releases`, {
          token: tokens.maintainer,
          body: { tag_name: "v1.0.0", draft: true },
        })
      ).status,
    ).toBe(422);
  });

  it("lets a writer publish a release for an existing tag, as GitHub does", async () => {
    const repository = await seedRepository("spent-tag");
    await call("POST", `/repos/${repository.fullName}/git/refs`, {
      token: tokens.owner,
      body: { ref: "refs/tags/v0.9.0", sha: repository.base },
    });
    const created = await call("POST", `/repos/${repository.fullName}/releases`, {
      token: tokens.writer,
      body: { tag_name: "v0.9.0" },
    });
    expect(created.status).toBe(201);
    expect(created.json).toMatchObject({ draft: false, author: { login: "writer" } });
  });

  it("downloads through one redirect to a short-lived object URL, never a draft's asset", async () => {
    const repository = await seedRepository("downloads");
    const { draft, asset } = await draftWithAsset(repository.fullName, tokens.maintainer, "v1.0.0");
    const download = `/${repository.fullName}/releases/download/v1.0.0/manifest.json`;
    expect((await call("GET", download, { origin: github.origins.web })).status).toBe(404);

    const viaApi = await call("GET", `/repos/${repository.fullName}/releases/assets/${asset.id}`, {
      token: tokens.maintainer,
      headers: { accept: "application/octet-stream" },
    });
    expect(viaApi.status).toBe(302);
    expect(new URL(viaApi.headers.get("location") as string).origin).toBe(github.origins.objects);

    await call("PATCH", `/repos/${repository.fullName}/releases/${draft.id}`, {
      token: tokens.maintainer,
      body: { draft: false },
    });
    const redirect = await call("GET", download, { origin: github.origins.web });
    expect(redirect.status).toBe(302);
    const location = redirect.headers.get("location") as string;
    expect(new URL(location).origin).toBe(github.origins.objects);
    const bytes = await fetch(location);
    expect(Buffer.from(await bytes.arrayBuffer()).toString()).toBe('{"version":"1.0.0"}');
    expect((await fetch(`${github.origins.objects}/release-assets/forged`)).status).toBe(403);
    // A client that forwards its token across the redirect is refused, as GitHub's storage refuses it.
    const second = (await call("GET", download, { origin: github.origins.web })).headers.get(
      "location",
    ) as string;
    expect(
      (await fetch(second, { headers: { authorization: `Bearer ${tokens.reader}` } })).status,
    ).toBe(400);
  });

  it("leads whoever asks its pages to the newest full release, or to the list while there is none", async () => {
    const repository = await seedRepository("newest");
    const releases = `${github.origins.web}/${repository.fullName}/releases`;
    const latest = async () => {
      const page = `/${repository.fullName}/releases/latest`;
      const { headers, status } = await call("HEAD", page, { origin: github.origins.web });
      expect(status).toBe(302);
      return headers.get("location");
    };
    const publish = (tag: string, prerelease: boolean) =>
      call("POST", `/repos/${repository.fullName}/releases`, {
        token: tokens.maintainer,
        body: { prerelease, tag_name: tag },
      });
    expect(await latest()).toBe(releases);
    await publish("v1.0.0-rc.1", true);
    expect(await latest()).toBe(releases);
    await publish("v1.0.0", false);
    expect(await latest()).toBe(`${releases}/tag/v1.0.0`);
    // Its front page, for the time that GitHub has.
    const front = await call("HEAD", "/", { origin: github.origins.web });
    expect(front.status).toBe(200);
    expect(Date.parse(front.headers.get("date") ?? "")).toBeGreaterThan(Date.now() - 60_000);
  });

  it("pages long lists with a Link header", async () => {
    const repository = await seedRepository("pagination");
    for (const tag of ["v1.0.0", "v1.0.1", "v1.0.2"]) {
      await call("POST", `/repos/${repository.fullName}/releases`, {
        token: tokens.maintainer,
        body: { tag_name: tag },
      });
    }
    const first = await call("GET", `/repos/${repository.fullName}/releases?per_page=2`);
    expect(first.json.map((release: { tag_name: string }) => release.tag_name)).toEqual([
      "v1.0.2",
      "v1.0.1",
    ]);
    const next = /<([^>]+)>; rel="next"/.exec(first.headers.get("link") ?? "")?.[1] as string;
    const second = await call("GET", new URL(next).pathname + new URL(next).search);
    expect(second.json.map((release: { tag_name: string }) => release.tag_name)).toEqual([
      "v1.0.0",
    ]);
    expect(second.headers.get("link")).not.toContain('rel="next"');
  });
});

describe("CI evidence", () => {
  it("serves check runs with their app and suite, and the workflow run behind a suite", async () => {
    const repository = await seedRepository("checks");
    const run = github.addWorkflowRun(repository.fullName, {
      name: "CI",
      path: ".github/workflows/ci.yml",
      event: "push",
      headBranch: "main",
      headSha: repository.base,
      conclusion: "success",
    });
    github.addCheckRun(repository.fullName, {
      name: "verify",
      headSha: repository.base,
      conclusion: "failure",
      checkSuiteId: run.check_suite_id,
    });
    github.addCheckRun(repository.fullName, {
      name: "verify",
      headSha: repository.base,
      conclusion: "success",
      checkSuiteId: run.check_suite_id,
    });
    github.addCheckRun(repository.fullName, {
      name: "verify",
      headSha: repository.base,
      conclusion: "success",
      app: { id: 999, slug: "impostor" },
    });

    const latest = await call(
      "GET",
      `/repos/${repository.fullName}/commits/${repository.base}/check-runs?check_name=verify`,
    );
    expect(latest.json.total_count).toBe(2);
    const fromActions = latest.json.check_runs.find(
      (check: { app: { id: number } }) => check.app.id === GITHUB_ACTIONS_APP.id,
    );
    expect(fromActions).toMatchObject({
      conclusion: "success",
      check_suite: { id: run.check_suite_id },
    });
    const all = await call(
      "GET",
      `/repos/${repository.fullName}/commits/main/check-runs?filter=all&app_id=${GITHUB_ACTIONS_APP.id}`,
    );
    expect(all.json.total_count).toBe(2);
    const runs = await call(
      "GET",
      `/repos/${repository.fullName}/actions/runs?check_suite_id=${run.check_suite_id}`,
    );
    expect(runs.json.workflow_runs).toEqual([
      expect.objectContaining({ id: run.id, path: ".github/workflows/ci.yml", event: "push" }),
    ]);

    github.addPullRequest(repository.fullName, {
      number: 7,
      title: "Change",
      headRef: "change",
      headSha: "a".repeat(40),
      mergeCommitSha: repository.base,
      merged: true,
    });
    const pulls = await call(
      "GET",
      `/repos/${repository.fullName}/commits/${repository.base}/pulls`,
    );
    expect(pulls.json).toEqual([expect.objectContaining({ number: 7, merged: true })]);
  });
});

describe("faults", () => {
  it("drops a connection after the write, so the write happened but no answer came", async () => {
    const repository = await seedRepository("interrupt-after");
    github.addFault({
      role: "api",
      method: "POST",
      path: `/repos/${repository.fullName}/git/refs`,
      fault: { kind: "interrupt", when: "after" },
    });
    await expect(
      call("POST", `/repos/${repository.fullName}/git/refs`, {
        token: tokens.owner,
        body: { ref: "refs/heads/side", sha: repository.base },
      }),
    ).rejects.toThrow();
    expect((await call("GET", `/repos/${repository.fullName}/git/ref/heads/side`)).status).toBe(
      200,
    );
  });

  it("drops a connection before the write, so nothing happened", async () => {
    const repository = await seedRepository("interrupt-before");
    github.addFault({
      role: "api",
      method: "POST",
      path: "/repos/*/git/refs",
      fault: { kind: "interrupt", when: "before" },
    });
    await expect(
      call("POST", `/repos/${repository.fullName}/git/refs`, {
        token: tokens.owner,
        body: { ref: "refs/heads/side", sha: repository.base },
      }),
    ).rejects.toThrow();
    expect((await call("GET", `/repos/${repository.fullName}/git/ref/heads/side`)).status).toBe(
      404,
    );
  });

  it("answers a stale read with an earlier answer, injects a status, and redirects elsewhere", async () => {
    const repository = await seedRepository("stale");
    const created = await call("POST", `/repos/${repository.fullName}/releases`, {
      token: tokens.maintainer,
      body: { tag_name: "v1.0.0", body: "first" },
    });
    const read = () => call("GET", `/repos/${repository.fullName}/releases/${created.json.id}`);
    expect((await read()).json.body).toBe("first");
    await call("PATCH", `/repos/${repository.fullName}/releases/${created.json.id}`, {
      token: tokens.maintainer,
      body: { body: "second" },
    });
    github.addFault({
      role: "api",
      method: "GET",
      path: `/repos/${repository.fullName}/releases/*`,
      fault: { kind: "stale" },
    });
    expect((await read()).json.body).toBe("first");
    expect((await read()).json.body).toBe("second");

    github.addFault({
      role: "api",
      path: `/repos/${repository.fullName}`,
      fault: { kind: "status", status: 502 },
    });
    expect((await call("GET", `/repos/${repository.fullName}`)).status).toBe(502);
    github.addFault({
      role: "web",
      path: "/*/releases/download/*",
      fault: { kind: "redirect", location: "https://example.invalid/elsewhere" },
    });
    const redirected = await call("GET", `/${repository.fullName}/releases/download/v1.0.0/x`, {
      origin: github.origins.web,
    });
    expect(redirected.headers.get("location")).toBe("https://example.invalid/elsewhere");
    expect(
      github.events().some((event) => event.kind === "request" && event.fault === "stale"),
    ).toBe(true);
  });

  it("redirects Git over HTTP when told to, and takes no other fault there", async () => {
    const repository = await seedRepository("git-redirect");
    const refs = `/${repository.fullName}.git/info/refs?service=git-upload-pack`;
    // A status fault on Git's paths is not Git's to take: Git is served as it is.
    github.addFault({
      role: "web",
      path: `/${repository.fullName}.git/*`,
      fault: { kind: "status", status: 502 },
    });
    expect((await call("GET", refs, { origin: github.origins.web })).status).toBe(200);
    github.addFault({
      role: "web",
      path: `/${repository.fullName}.git/*`,
      fault: { kind: "redirect", location: "https://example.invalid/other.git/info/refs" },
    });
    const redirected = await call("GET", refs, { origin: github.origins.web });
    expect(redirected.status).toBe(302);
    expect(redirected.headers.get("location")).toBe("https://example.invalid/other.git/info/refs");
    expect((await call("GET", refs, { origin: github.origins.web })).status).toBe(200);
  });

  it("limits anonymous API reads and says so in GitHub's headers", async () => {
    const repository = await seedRepository("rate-limit");
    github.resetRateLimits();
    github.setAnonymousRateLimit(2);
    try {
      const first = await call("GET", `/repos/${repository.fullName}`);
      expect(first.headers.get("x-ratelimit-remaining")).toBe("1");
      await call("GET", `/repos/${repository.fullName}`);
      const refused = await call("GET", `/repos/${repository.fullName}`);
      expect(refused.status).toBe(403);
      expect(refused.headers.get("x-ratelimit-remaining")).toBe("0");
      expect(Number(refused.headers.get("x-ratelimit-reset"))).toBeGreaterThan(Date.now() / 1000);
      expect(
        (await call("GET", `/repos/${repository.fullName}`, { token: tokens.reader })).status,
      ).toBe(200);
    } finally {
      github.setAnonymousRateLimit(60);
      github.resetRateLimits();
    }
  });
});

describe("Actions OIDC and attestations", () => {
  it("issues a job's ID token with the claims a registry checks, verifiable with the published keys", async () => {
    const repository = await seedRepository("oidc");
    const job = github.issueJobCredentials({
      repository: repository.fullName,
      contents: "read",
      claims: { environment: "release" },
    });
    const refused = await fetch(`${job.idTokenRequestUrl}&audience=npm:registry.npmjs.org`, {
      headers: { authorization: "Bearer wrong" },
    });
    expect(refused.status).toBe(401);
    const response = await fetch(`${job.idTokenRequestUrl}&audience=npm:registry.npmjs.org`, {
      headers: { authorization: `Bearer ${job.idTokenRequestToken}` },
    });
    const { value } = (await response.json()) as { value: string };
    const configuration = (await (
      await fetch(`${github.origins.actions}/.well-known/openid-configuration`)
    ).json()) as {
      issuer: string;
      jwks_uri: string;
    };
    const jwks = (await (await fetch(configuration.jwks_uri)).json()) as { keys: [] };
    const claims = verifyIdToken(value, jwks, {
      issuer: configuration.issuer,
      audience: "npm:registry.npmjs.org",
    });
    expect(claims).toMatchObject({
      repository: repository.fullName,
      repository_id: String(repository.id),
      repository_owner_id: String(repository.ownerId),
      ref: "refs/heads/main",
      sha: repository.base,
      workflow_ref: `${repository.fullName}/.github/workflows/release.yml@refs/heads/main`,
      environment: "release",
      sub: `repo:${repository.fullName}:environment:release`,
      run_id: String(job.runId),
    });
    expect(
      verifyIdToken(value, jwks, { issuer: configuration.issuer, audience: "another" }),
    ).toBeUndefined();
    const [header, payload] = value.split(".") as [string, string];
    const forged = Buffer.from(JSON.stringify({ ...claims, repository: "someone/else" })).toString(
      "base64url",
    );
    expect(
      verifyIdToken(`${header}.${forged}.${value.split(".")[2]}`, jwks, {
        issuer: configuration.issuer,
        audience: "npm:registry.npmjs.org",
      }),
    ).toBeUndefined();
    expect(payload).not.toBe(forged);
  });

  it("stores an attestation bundle and finds it by subject digest", async () => {
    const repository = await seedRepository("attestations");
    const digest = "b".repeat(64);
    const statement = {
      _type: "https://in-toto.io/Statement/v1",
      subject: [{ name: "manifest.json", digest: { sha256: digest } }],
    };
    const bundle = {
      mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json",
      dsseEnvelope: {
        payload: Buffer.from(JSON.stringify(statement)).toString("base64"),
        payloadType: "application/vnd.in-toto+json",
        signatures: [],
      },
    };
    const job = github.issueJobCredentials({ repository: repository.fullName, contents: "write" });
    expect(
      (
        await call("POST", `/repos/${repository.fullName}/attestations`, {
          token: job.token,
          body: { bundle },
        })
      ).status,
    ).toBe(201);
    const found = await call("GET", `/repos/${repository.fullName}/attestations/sha256:${digest}`);
    expect(found.json.attestations).toEqual([{ bundle, repository_id: repository.id }]);
    // A job's token reads it too; an App installation token, whose grant names Contents only, is
    // refused, as GitHub refuses a token without Attestations: read.
    expect(
      (
        await call("GET", `/repos/${repository.fullName}/attestations/sha256:${digest}`, {
          token: job.token,
        })
      ).status,
    ).toBe(200);
    const app = github.issueAppToken(releaseApp.slug, {
      contents: "write",
      repositories: [repository.fullName],
    });
    const refused = await call(
      "GET",
      `/repos/${repository.fullName}/attestations/sha256:${digest}`,
      {
        token: app,
      },
    );
    expect(refused.status).toBe(403);
    expect(
      (await call("GET", `/repos/${repository.fullName}/attestations/sha256:${"c".repeat(64)}`))
        .status,
    ).toBe(404);
  });
});

describe("out-of-process control", () => {
  it("runs control calls only with the control token, and only the listed methods", async () => {
    const control = (method: string, args: unknown[], token = github.controlToken) =>
      call("POST", `/_fake/control/${method}`, { token, body: args });
    expect((await control("addUser", ["remote-user"], "wrong")).status).toBe(401);
    expect((await control("repositoryState", ["x/y"])).status).toBe(404);
    const added = await control("addUser", ["remote-user"]);
    expect(added.status).toBe(200);
    expect(added.json).toMatchObject({
      login: "remote-user",
      token: expect.stringMatching(/^ghp_/),
    });
    expect((await control("addUser", ["remote-user"])).status).toBe(400);
  });

  it("runs as its own process, printing its origins and control token", async () => {
    const child = spawn(process.execPath, [path.join("scripts", "lib", "fake-github", "cli.ts")], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    try {
      const line = await new Promise<string>((resolve, reject) => {
        let text = "";
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
          text += chunk;
          if (text.includes("\n")) resolve(text.slice(0, text.indexOf("\n")));
        });
        child.once("exit", () => reject(new Error("the fake GitHub exited before it listened")));
      });
      const { origins, controlToken } = JSON.parse(line) as {
        origins: { api: string };
        controlToken: string;
      };
      const response = await fetch(`${origins.api}/_fake/control/createRepository`, {
        method: "POST",
        headers: { authorization: `Bearer ${controlToken}`, "content-type": "application/json" },
        body: JSON.stringify([{ owner: OWNER, name: "remote" }]),
      });
      expect(response.status).toBe(200);
      expect((await fetch(`${origins.api}/repos/${OWNER}/remote`)).status).toBe(200);
    } finally {
      const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      expect(await exited).toBe(0);
    }
  });
});
