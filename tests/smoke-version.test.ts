import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { repositoryRoot } from "./release-test-support.ts";

/**
 * The release version the deploy smoke tests an image as (`smoke_platform_version` in
 * scripts/smoke-deploy.sh), run as the script runs it, against real Git repositories whose release
 * tags are NOT ancestors of main (ADR 0070, 0082). A release commit is its own release (#170); a
 * development checkout is the next release of its line, read from the tags, never from main's files;
 * and an unreadable tag list is a failure, never a guess.
 */

const execFileAsync = promisify(execFile);
const identity = {
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_AUTHOR_NAME: "Test",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
let work: string;
let fn: string;

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    env: { ...(process.env as Record<string, string>), ...identity },
  });
  return stdout.trim();
}

async function setVersion(cwd: string, version: string): Promise<void> {
  await writeFile(
    path.join(cwd, "package.json"),
    `{\n  "name": "ekklesia",\n  "version": "${version}",\n  "private": true\n}\n`,
  );
}

async function commit(cwd: string, message: string): Promise<void> {
  await git(cwd, "add", "--all");
  await git(cwd, "commit", "--quiet", "--allow-empty", "-m", message);
}

async function decide(cwd: string): Promise<{ version?: string; failure?: string }> {
  try {
    const { stdout } = await execFileAsync(
      "bash",
      ["-c", `set -Eeuo pipefail; ${fn}\nsmoke_platform_version`],
      { cwd, env: { ...(process.env as Record<string, string>), ...identity } },
    );
    return { version: stdout.trim() };
  } catch (error) {
    return { failure: (error as { stderr?: string }).stderr ?? "" };
  }
}

/**
 * A server repository whose main states `mainVersion`, with release tags each on a release commit off
 * main (main plus the version edit, as the release workflow makes them), and a fresh shallow clone of
 * it at `at`, without tags, as CI's checkout is.
 */
async function scenario(options: {
  mainVersion: string;
  releases?: readonly string[];
  annotated?: boolean;
  at?: string;
}): Promise<string> {
  const root = await mkdtemp(path.join(work, "scenario-"));
  const origin = path.join(root, "origin.git");
  const seed = path.join(root, "seed");
  await git(root, "init", "--quiet", "--bare", "--initial-branch=main", origin);
  await git(root, "init", "--quiet", "--initial-branch=main", seed);
  await setVersion(seed, options.mainVersion);
  await commit(seed, "main's work");
  for (const version of options.releases ?? []) {
    await git(seed, "checkout", "--quiet", "--detach");
    await setVersion(seed, version);
    await commit(seed, `chore(release): ${version}`);
    await git(seed, "tag", ...(options.annotated ? ["-a", "-m", version] : []), `v${version}`);
    await git(seed, "checkout", "--quiet", "main");
  }
  await commit(seed, "more of main's work");
  await git(seed, "push", "--quiet", origin, "main", "--tags");
  const clone = path.join(root, "clone");
  await git(root, "clone", "--quiet", "--depth", "1", "--no-tags", `file://${origin}`, clone);
  if (options.at !== undefined) {
    await git(clone, "fetch", "--quiet", "--depth", "1", "origin", `refs/tags/${options.at}`);
    await git(clone, "checkout", "--quiet", "--detach", "FETCH_HEAD");
  }
  return clone;
}

beforeAll(async () => {
  work = await mkdtemp(path.join(tmpdir(), "ekklesia-smoke-version-"));
  const script = await readFile(path.join(repositoryRoot, "scripts/smoke-deploy.sh"), "utf8");
  const match = /^smoke_platform_version\(\) \{\n[\s\S]*?^\}$/mu.exec(script);
  if (match === null) throw new Error("smoke_platform_version is missing from smoke-deploy.sh");
  fn = match[0];
});

afterAll(async () => {
  await rm(work, { force: true, recursive: true });
});

describe("the release version a deploy smoke image is tested as", () => {
  it("is the next release of main's line, from the tags, never from main's files", async () => {
    expect(
      await decide(
        await scenario({ mainVersion: "0.2.0-development", releases: ["0.2.9", "0.2.10"] }),
      ),
    ).toEqual({ version: "0.2.11" });
  });

  it("is the line's first release when a reviewed change opened a line that has none yet", async () => {
    expect(
      await decide(
        await scenario({ mainVersion: "0.3.0-development", releases: ["0.2.9", "0.2.10"] }),
      ),
    ).toEqual({ version: "0.3.0" });
  });

  it("is the release itself at a release commit, not the next patch (#170)", async () => {
    for (const annotated of [false, true]) {
      expect(
        await decide(
          await scenario({
            annotated,
            at: "v0.2.10",
            mainVersion: "0.2.0-development",
            releases: ["0.2.9", "0.2.10"],
          }),
        ),
      ).toEqual({ version: "0.2.10" });
    }
  });

  it("counts the releases made before the move to GitHub as tags", async () => {
    const clone = await scenario({ mainVersion: "0.2.0-development" });
    await mkdir(path.join(clone, ".github"), { recursive: true });
    await writeFile(
      path.join(clone, ".github", "earlier-releases.txt"),
      "# releases from the previous host\n0.2.9\n 0.2.10 # the last\n",
    );
    expect(await decide(clone)).toEqual({ version: "0.2.11" });
  });

  it("fails, never guesses, when no release tag can be read", async () => {
    const outcome = await decide(await scenario({ mainVersion: "0.2.0-development" }));
    expect(outcome.version).toBeUndefined();
    expect(outcome.failure).toContain("Set EKKLESIA_SMOKE_PLATFORM_VERSION");
  });

  it("is what the smoke uses when no version is named, and a failure stops it", async () => {
    const script = await readFile(path.join(repositoryRoot, "scripts/smoke-deploy.sh"), "utf8");
    expect(script).toContain(
      'platform_version="$(smoke_platform_version)" || fail "the platform version could not be decided."',
    );
    expect(script).not.toContain("next_release_version");
  });
});
