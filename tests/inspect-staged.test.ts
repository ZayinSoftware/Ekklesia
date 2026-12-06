import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  inspectStaged,
  type MaintainerNpm,
  parseInspectArguments,
  report,
} from "../scripts/inspect-staged.ts";
import { STAGING_EVIDENCE_FORMAT } from "../scripts/publish-package-train.ts";

/**
 * The maintainer's attended inspection (ADR 0108 §9), against a stand-in for npm: what it runs, and
 * how it judges each pending submission. `tests/package-publication.integration.ts` runs it with the
 * real npm CLI against the npm staging shim.
 */

const REGISTRY = "https://registry.npmjs.org/";
const VERSION = "0.2.11";
const tarballs: Record<string, Buffer> = {
  "@ekklesia/contracts": Buffer.from("contracts tarball"),
  "@ekklesia/ui": Buffer.from("ui tarball"),
};
const integrity = (bytes: Buffer) =>
  `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
const ID = {
  contracts: "11111111-1111-4111-8111-111111111111",
  ui: "22222222-2222-4222-8222-222222222222",
  rogue: "33333333-3333-4333-8333-333333333333",
  old: "44444444-4444-4444-8444-444444444444",
};

function evidence(ui: Record<string, unknown> = {}) {
  return {
    packageTrain: { manifestSha256: "f".repeat(64), revision: "a".repeat(40), version: VERSION },
    packages: [
      {
        integrity: integrity(tarballs["@ekklesia/contracts"] as Buffer),
        name: "@ekklesia/contracts",
        run: { attempt: "1", id: "1" },
        stageId: ID.contracts,
        state: "staged",
        version: VERSION,
      },
      {
        integrity: integrity(tarballs["@ekklesia/ui"] as Buffer),
        name: "@ekklesia/ui",
        run: { attempt: "1", id: "1" },
        stageId: ID.ui,
        state: "staged",
        version: VERSION,
        ...ui,
      },
    ],
    registry: REGISTRY,
    stagingEvidence: STAGING_EVIDENCE_FORMAT,
    stagingTag: "ekklesia-staging",
  };
}

interface Pending {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly bytes: Buffer;
}

/** npm as the maintainer: lists the pending submissions and downloads one as npm 11.21.3 names it. */
function standInNpm(pending: readonly Pending[], calls: string[][] = []): MaintainerNpm {
  return async (args, cwd) => {
    calls.push([...args]);
    if (args[0] === "stage" && args[1] === "list") {
      return {
        exitCode: 0,
        stderr: "",
        stdout: JSON.stringify(
          pending.map((entry) => ({
            actor: "github-actions",
            actorType: "oidc",
            createdAt: "2026-12-06T00:00:00.000Z",
            id: entry.id,
            packageName: entry.name,
            shasum: "0".repeat(40),
            status: "pending",
            tag: "ekklesia-staging",
            version: entry.version,
          })),
        ),
      };
    }
    if (args[0] === "stage" && args[1] === "download") {
      const entry = pending.find((candidate) => candidate.id === args[2]);
      if (entry === undefined) return { exitCode: 1, stderr: "npm error code E404\n", stdout: "" };
      const file = `${entry.name.replace("@", "").replace("/", "-")}-${entry.version}-${entry.id}.tgz`;
      await writeFile(path.join(cwd, file), entry.bytes);
      return { exitCode: 0, stderr: "", stdout: `${file}\n` };
    }
    return { exitCode: 1, stderr: "npm error code EUSAGE\n", stdout: "" };
  };
}

const releasePending: Pending[] = [
  {
    bytes: tarballs["@ekklesia/contracts"] as Buffer,
    id: ID.contracts,
    name: "@ekklesia/contracts",
    version: VERSION,
  },
  { bytes: tarballs["@ekklesia/ui"] as Buffer, id: ID.ui, name: "@ekklesia/ui", version: VERSION },
];

describe("the attended inspection of staged packages", () => {
  it("lists and downloads, never approves or rejects, and says each of the release's own may be approved", async () => {
    const calls: string[][] = [];
    const inspection = await inspectStaged({
      evidence: evidence(),
      npm: standInNpm(
        [
          ...releasePending,
          // Another version of a release package, and a package of no release here.
          {
            bytes: Buffer.from("old"),
            id: ID.old,
            name: "@ekklesia/ui",
            version: "0.2.10",
          },
          { bytes: Buffer.from("x"), id: ID.rogue, name: "left-pad", version: VERSION },
        ],
        calls,
      ),
    });
    expect(inspection.clean).toBe(true);
    expect(
      inspection.submissions.map((entry) => [entry.name, entry.version, entry.verdict]),
    ).toEqual([
      ["@ekklesia/contracts", VERSION, "approve"],
      ["@ekklesia/ui", VERSION, "approve"],
      ["@ekklesia/ui", "0.2.10", "other-version"],
    ]);
    expect(inspection.submissions[0]?.integrity).toBe(
      integrity(tarballs["@ekklesia/contracts"] as Buffer),
    );
    // Only listing and downloading, against the registry the evidence names.
    expect(calls).toEqual([
      ["stage", "list", "--json", "--registry", REGISTRY],
      ["stage", "download", ID.contracts, "--registry", REGISTRY],
      ["stage", "download", ID.ui, "--registry", REGISTRY],
    ]);
    expect(report(inspection).join("\n")).toContain("APPROVE  @ekklesia/ui@0.2.11");
  });

  it("says to reject other bytes and a submission the release did not record, and notices one gone", async () => {
    const rogue: Pending = {
      bytes: tarballs["@ekklesia/ui"] as Buffer,
      id: ID.rogue,
      name: "@ekklesia/ui",
      version: VERSION,
    };
    const otherBytes = await inspectStaged({
      evidence: evidence(),
      npm: standInNpm([
        releasePending[0] as Pending,
        { ...(releasePending[1] as Pending), bytes: Buffer.from("tampered") },
      ]),
    });
    expect(otherBytes.clean).toBe(false);
    expect(otherBytes.submissions[1]).toMatchObject({
      reason: "its bytes are not the ones the release sealed",
      verdict: "reject",
    });

    // The release's bytes, but not the submission this release recorded: still rejected.
    const unrecorded = await inspectStaged({
      evidence: evidence(),
      npm: standInNpm([releasePending[0] as Pending, rogue]),
    });
    expect(unrecorded.clean).toBe(false);
    expect(unrecorded.submissions[1]).toMatchObject({ id: ID.rogue, verdict: "reject" });
    // The recorded one is no longer pending: approved, rejected or expired.
    expect(unrecorded.notPending).toEqual(["@ekklesia/ui"]);
    expect(report(unrecorded).join("\n")).toContain("Nothing was approved or rejected.");

    // A package already published is not expected to be pending.
    const published = await inspectStaged({
      evidence: evidence({ state: "published" }),
      npm: standInNpm([releasePending[0] as Pending]),
    });
    expect(published).toMatchObject({ clean: true, notPending: [] });
  });

  it("refuses evidence that is not a release's, and says to sign in when npm refuses", async () => {
    for (const value of [
      { packages: [] },
      { ...evidence(), registry: "http://registry.example/" },
      { ...evidence(), packages: [] },
      {
        ...evidence(),
        packages: [{ ...evidence().packages[0], name: "left-pad" }],
      },
    ]) {
      await expect(inspectStaged({ evidence: value, npm: standInNpm([]) })).rejects.toMatchObject({
        code: "INVALID_EVIDENCE",
      });
    }
    const signedOut: MaintainerNpm = async () => ({
      exitCode: 1,
      stderr:
        "npm error code E401\nnpm error 401 Unauthorized - GET https://registry.npmjs.org/-/stage\n",
      stdout: "",
    });
    await expect(inspectStaged({ evidence: evidence(), npm: signedOut })).rejects.toThrow(
      "npm stage list failed (E401). Sign in to npm as yourself (npm login) and run it again.",
    );
  });

  it("takes the evidence and optionally an npm, and nothing that approves", async () => {
    expect(parseInspectArguments(["--evidence", "staging-evidence.json"])).toEqual({
      evidence: "staging-evidence.json",
    });
    for (const argv of [
      [],
      ["--evidence"],
      ["--evidence", "a.json", "--approve", "yes"],
      ["--evidence", "a.json", "--evidence", "b.json"],
    ]) {
      expect(() => parseInspectArguments(argv), argv.join(" ")).toThrow();
    }
    // The tool's own source never names an approving or rejecting command.
    const source = await readFile(new URL("../scripts/inspect-staged.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/["']stage["'],\s*["'](?:approve|reject|publish)["']/u);
    expect(source).not.toMatch(/\/-\/stage|fetch\(|method:/u);
  });
});
