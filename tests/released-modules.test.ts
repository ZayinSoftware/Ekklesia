import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { packageUrl, parseReleasedModules } from "../scripts/lib/released-modules.mjs";
import {
  firstPartyModulesFromFile,
  moduleReleaseRecordsFromFile,
} from "../scripts/release-module-ranges.ts";
import { repositoryRoot } from "./release-test-support.ts";

/**
 * Until 0.3.0 every published module keeps working (ADR 0175). Core's checks prove it with the packages
 * themselves, so the list of them may not have a gap, and the run may not quietly stop.
 */

const read = (file: string) => readFile(path.join(repositoryRoot, file), "utf8");
const LIST = ".github/released-modules.json";

interface Job {
  steps: { if?: string; run?: string; env?: Record<string, string> }[];
}

describe("the list of published modules", () => {
  it("has every first-party module, except one that has no release yet", async () => {
    const listed = parseReleasedModules(await read(LIST)).map((entry) => entry.repository);
    const { problems, unreleased } = moduleReleaseRecordsFromFile(
      await read(".github/first-party-module-releases.json"),
    );
    expect(problems).toEqual([]);
    const firstParty = firstPartyModulesFromFile(await read(".github/first-party-modules.txt"));
    const waiting = unreleased.map((entry) => entry.repository);
    expect([...listed, ...waiting].sort()).toEqual([...firstParty].sort());
  });

  it("names each package's own release page", async () => {
    const [signage] = parseReleasedModules(await read(LIST));
    expect(signage && packageUrl(signage)).toMatch(
      /^https:\/\/github\.com\/ZayinSoftware\/Signage\/releases\/download\/v([\d.]+)\/signage-\1-linux-x64-glibc\.tar\.gz$/u,
    );
  });

  it("is refused when an entry is wrong", () => {
    const entry = {
      module: "notes",
      package: "notes-1.2.3-any.tar.gz",
      repository: "ZayinSoftware/Notes",
      sha256: "a".repeat(64),
      stores: { body: {}, path: "/notes" },
      version: "1.2.3",
    };
    const list = (...modules: object[]) => JSON.stringify({ modules, releasedModules: 1 });
    expect(parseReleasedModules(list(entry))).toHaveLength(1);
    expect(() => parseReleasedModules(list())).toThrow("at least one module");
    expect(() => parseReleasedModules(list(entry, entry))).toThrow("notes is there twice");
    for (const [change, reason] of [
      [{ module: "../notes" }, "a module id"],
      [{ repository: "Someone/Notes" }, "repository"],
      [{ version: "1.2.3-rc.1" }, "version"],
      [{ package: "notes-1.2.4-any.tar.gz" }, "package file"],
      [{ package: "notes-1.2.3-linux-arm64-glibc.tar.gz" }, "package file"],
      [{ sha256: "abc" }, "sha256"],
      [{ stores: { body: {}, path: "/../core" } }, "what is stored"],
      [{ stores: undefined }, "what is stored"],
    ] as const) {
      expect(() => parseReleasedModules(list({ ...entry, ...change })), reason).toThrow(reason);
    }
  });
});

describe("the published modules in Core's checks", () => {
  it("run in a job every pull request needs, on the split topology", async () => {
    const { jobs } = parse(await read(".github/workflows/ci.yml")) as { jobs: Record<string, Job> };
    const step = jobs["deploy-smoke"]?.steps.find(
      (candidate) => candidate.env?.EKKLESIA_SMOKE_SCENARIO === "released",
    );
    expect(step).toMatchObject({
      env: { EKKLESIA_SMOKE_TOPOLOGY: "split" },
      if: "matrix.topology == 'same-origin' && needs.queue-reuse.outputs.reuse != 'true'",
      run: "bash scripts/smoke-deploy.sh",
    });
  });

  it("are the packages the list names, never a newer or a rebuilt one", async () => {
    const script = await read("scripts/smoke-deploy.sh");
    expect(script).toContain(`released_modules_file="${LIST}"`);
    const fetched = script.slice(
      script.indexOf('step "Fetching the published modules'),
      script.indexOf('if [[ "$scenario" == upgrade ]]; then\n  step "Fetching'),
    );
    expect(fetched).toContain('echo "${package_sha256}  ${package_archive}"');
    expect(fetched).toContain('sha256sum -c --quiet "${package_archive}.sha256"');
    expect(fetched).not.toContain("latest");
  });
});
