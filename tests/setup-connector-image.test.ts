import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { repositoryRoot } from "./release-test-support.ts";

/** A Dockerfile's instructions, without its comments. */
async function read(file: string): Promise<string> {
  return (await readFile(path.join(repositoryRoot, file), "utf8")).replace(/^\s*#.*\n/gmu, "");
}

describe("the setup connector's image (ADR 0135 §3)", () => {
  it("starts from exactly the platform image's base", async () => {
    const base = /^FROM (\S+@sha256:[0-9a-f]{64}) AS base$/mu;
    const connector = base.exec(await read("deploy/setup-connector.Dockerfile"))?.[1];
    expect(connector).toBeDefined();
    expect(connector).toBe(base.exec(await read("deploy/Dockerfile"))?.[1]);
  });

  it("installs only what the lockfile names, and runs as nobody in particular", async () => {
    const dockerfile = await read("deploy/setup-connector.Dockerfile");
    const installs = dockerfile.match(/pnpm install[^\n]*/gu) ?? [];
    expect(installs).toHaveLength(2);
    for (const install of installs) {
      expect(install).toContain("--frozen-lockfile");
      expect(install).toContain('--filter "@ekklesia/setup-connector..."');
    }
    const runtime = dockerfile.slice(dockerfile.indexOf("AS runtime"));
    expect(runtime).toMatch(/^USER node$/mu);
    expect(runtime).not.toMatch(/^(?:ARG|EXPOSE|VOLUME|ENTRYPOINT)/mu);
    expect(runtime).toMatch(/^COPY --chmod=0755 apps\/setup\/transport\/ /mu);
  });

  it("is paired with by the browsers of exactly the Playwright version the page's tests use", async () => {
    const manifest = JSON.parse(await read("surfaces/setup/package.json"));
    const script = await read("scripts/test-setup-page.sh");
    expect(script).toMatch(
      new RegExp(
        `^browser_image="mcr\\.microsoft\\.com/playwright:v${manifest.devDependencies.playwright}-noble@sha256:[0-9a-f]{64}"$`,
        "mu",
      ),
    );
    expect(await read(".github/workflows/ci.yml")).toContain("bash scripts/test-setup-page.sh");
  });

  it("is no part of the platform image", async () => {
    const dockerfile = await read("deploy/Dockerfile");
    for (const root of ["/manifests", "/runtime"]) {
      expect(dockerfile).toContain(
        `rm -r ${root}/apps/setup ${root}/packages/setup-link ${root}/surfaces/setup`,
      );
    }
  });
});
