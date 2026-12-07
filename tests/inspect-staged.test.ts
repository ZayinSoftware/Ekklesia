import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  type Inspection,
  inspectStaged,
  type MaintainerNpm,
  NPM_REGISTRY,
  parseInspectArguments,
  RELEASE_REPOSITORY,
  report,
} from "../scripts/inspect-staged.ts";
import { PUBLIC_PACKAGES } from "../scripts/package-release.ts";
import { STAGING_EVIDENCE_FORMAT } from "../scripts/publish-package-train.ts";

/**
 * The maintainer's attended inspection (ADR 0108 §9), against a stand-in for npm: what it trusts,
 * what it runs, and how it judges each pending submission. `tests/package-publication.integration.ts`
 * runs it with the real npm CLI against the npm staging shim.
 */

const VERSION = "0.2.11";
const COMMIT = "a".repeat(40);
const NAMES = PUBLIC_PACKAGES.map((entry) => entry.name);
const tarballs = new Map(NAMES.map((name) => [name, Buffer.from(`${name} tarball`)]));
const bytesOf = (name: string) => tarballs.get(name) as Buffer;
const integrity = (bytes: Buffer) =>
  `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const json = (value: unknown) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
const TRAIN_SHA256 = "f".repeat(64);
const stageId = (index: number) =>
  `${index}${index}${index}${index}${index}${index}${index}${index}-1111-4111-8111-111111111111`;
const ID = {
  contracts: stageId(1),
  ui: stageId(2),
  rogue: "33333333-3333-4333-8333-333333333333",
  old: "44444444-4444-4444-8444-444444444444",
};

/** The release manifest the run sealed: Ekklesia's release of exactly its public train. */
function manifest(change: (value: Record<string, unknown>) => void = () => {}) {
  const value: Record<string, unknown> = {
    assets: [{ name: "ekklesia-package-train.json", sha256: TRAIN_SHA256, size: 1 }],
    base: "b".repeat(40),
    commit: COMMIT,
    main: { ci: {}, rules: [{ type: "pull_request" }] },
    packages: NAMES.map((name) => ({
      integrity: integrity(bytesOf(name)),
      name,
      version: VERSION,
    })),
    prerelease: false,
    releaseManifest: 1,
    repository: RELEASE_REPOSITORY,
    tag: `v${VERSION}`,
    version: VERSION,
  };
  change(value);
  return json(value);
}

/** The staging evidence the run kept: two packages staged by this release. */
function evidence(change: (value: Record<string, unknown>) => void = () => {}) {
  const value: Record<string, unknown> = {
    packageTrain: { manifestSha256: TRAIN_SHA256, revision: COMMIT, version: VERSION },
    packages: [
      {
        integrity: integrity(bytesOf("@ekklesia/contracts")),
        name: "@ekklesia/contracts",
        run: { attempt: "1", id: "1" },
        stageId: ID.contracts,
        state: "staged",
        version: VERSION,
      },
      {
        integrity: integrity(bytesOf("@ekklesia/ui")),
        name: "@ekklesia/ui",
        run: { attempt: "1", id: "1" },
        stageId: ID.ui,
        state: "staged",
        version: VERSION,
      },
    ],
    registry: NPM_REGISTRY,
    stagingEvidence: STAGING_EVIDENCE_FORMAT,
    stagingTag: "ekklesia-staging",
  };
  change(value);
  return json(value);
}

/** Changes one package of a file's `packages`. */
const packageChange =
  (name: string, change: Record<string, unknown>) => (value: Record<string, unknown>) => {
    value.packages = (value.packages as { name: string }[]).map((entry) =>
      entry.name === name ? { ...entry, ...change } : entry,
    );
  };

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
    bytes: bytesOf("@ekklesia/contracts"),
    id: ID.contracts,
    name: "@ekklesia/contracts",
    version: VERSION,
  },
  { bytes: bytesOf("@ekklesia/ui"), id: ID.ui, name: "@ekklesia/ui", version: VERSION },
];

/**
 * Inspects with the draft's files as given, and the run summary's SHA-256 of the files the run
 * really wrote (by default, the same files).
 */
function inspect(
  npm: MaintainerNpm,
  files: {
    manifest?: Buffer;
    evidence?: Buffer;
    summaryManifest?: Buffer;
    summaryEvidence?: Buffer;
    registry?: string;
  } = {},
): Promise<Inspection> {
  const manifestBytes = files.manifest ?? manifest();
  const evidenceBytes = files.evidence ?? evidence();
  return inspectStaged({
    evidence: evidenceBytes,
    evidenceSha256: sha256(files.summaryEvidence ?? evidenceBytes),
    manifest: manifestBytes,
    manifestSha256: sha256(files.summaryManifest ?? manifestBytes),
    npm,
    ...(files.registry === undefined ? {} : { registry: files.registry }),
  });
}

describe("the attended inspection of staged packages", () => {
  it("lists and downloads, never approves or rejects, and says each of the release's own may be approved", async () => {
    const calls: string[][] = [];
    const inspection = await inspect(
      standInNpm(
        [
          ...releasePending,
          // Another version of a release package, and a package of no release here.
          { bytes: Buffer.from("old"), id: ID.old, name: "@ekklesia/ui", version: "0.2.10" },
          { bytes: Buffer.from("x"), id: ID.rogue, name: "left-pad", version: VERSION },
        ],
        calls,
      ),
    );
    expect(inspection.clean).toBe(true);
    expect(
      inspection.submissions.map((entry) => [entry.name, entry.version, entry.verdict]),
    ).toEqual([
      ["@ekklesia/contracts", VERSION, "approve"],
      ["@ekklesia/ui", VERSION, "approve"],
      ["@ekklesia/ui", "0.2.10", "other-version"],
    ]);
    expect(inspection.submissions[0]?.integrity).toBe(integrity(bytesOf("@ekklesia/contracts")));
    // Only listing and downloading, on npm itself.
    expect(inspection.registry).toBe("https://registry.npmjs.org/");
    expect(calls).toEqual([
      ["stage", "list", "--json", "--registry", NPM_REGISTRY],
      ["stage", "download", ID.contracts, "--registry", NPM_REGISTRY],
      ["stage", "download", ID.ui, "--registry", NPM_REGISTRY],
    ]);
    expect(report(inspection).join("\n")).toContain("APPROVE  @ekklesia/ui@0.2.11");
  });

  it("says to reject other bytes and a submission the release did not record, and notices one gone", async () => {
    const rogue: Pending = { ...(releasePending[1] as Pending), id: ID.rogue };
    const otherBytes = await inspect(
      standInNpm([
        releasePending[0] as Pending,
        { ...(releasePending[1] as Pending), bytes: Buffer.from("tampered") },
      ]),
    );
    expect(otherBytes.clean).toBe(false);
    expect(otherBytes.submissions[1]).toMatchObject({
      reason: "its bytes are not the ones the release sealed",
      verdict: "reject",
    });

    // The release's bytes, but not the submission this release recorded: still rejected.
    const unrecorded = await inspect(standInNpm([releasePending[0] as Pending, rogue]));
    expect(unrecorded.clean).toBe(false);
    expect(unrecorded.submissions[1]).toMatchObject({ id: ID.rogue, verdict: "reject" });
    // The recorded one is no longer pending: approved, rejected or expired.
    expect(unrecorded.notPending).toEqual(["@ekklesia/ui"]);
    expect(report(unrecorded).join("\n")).toContain("Nothing was approved or rejected.");

    // A train package the evidence does not record at all, staged with the sealed bytes: rejected.
    const unstaged = await inspect(
      standInNpm([
        ...releasePending,
        {
          bytes: bytesOf("@ekklesia/module-sdk"),
          id: ID.rogue,
          name: "@ekklesia/module-sdk",
          version: VERSION,
        },
      ]),
    );
    expect(unstaged.submissions[2]).toMatchObject({
      name: "@ekklesia/module-sdk",
      verdict: "reject",
    });

    // A package already published is not expected to be pending.
    const published = await inspect(standInNpm([releasePending[0] as Pending]), {
      evidence: evidence(packageChange("@ekklesia/ui", { state: "published" })),
    });
    expect(published).toMatchObject({ clean: true, notPending: [] });
  });

  it("trusts the draft's files only as the run's summary states them", async () => {
    const npm = standInNpm(releasePending);
    // The draft's evidence was changed after the run kept it: here, to record a substituted stage
    // with bytes to match a changed digest.
    const substituted = evidence((value) => {
      packageChange("@ekklesia/ui", { stageId: ID.rogue })(value);
    });
    await expect(
      inspect(npm, { evidence: substituted, summaryEvidence: evidence() }),
    ).rejects.toMatchObject({
      code: "INVALID_EVIDENCE",
      message:
        "The staging evidence is not the one the run kept: its SHA-256 is not the run summary's.",
    });
    // The draft's manifest, changed to seal other bytes.
    const resealed = manifest(
      packageChange("@ekklesia/ui", { integrity: integrity(Buffer.from("tampered")) }),
    );
    await expect(
      inspect(npm, { manifest: resealed, summaryManifest: manifest() }),
    ).rejects.toMatchObject({
      code: "INVALID_MANIFEST",
      message:
        "The release manifest is not the one the run sealed: its SHA-256 is not the run summary's.",
    });
    // No SHA-256 at all.
    await expect(
      inspectStaged({
        evidence: evidence(),
        evidenceSha256: "",
        manifest: manifest(),
        manifestSha256: sha256(manifest()),
        npm,
      }),
    ).rejects.toMatchObject({ code: "INVALID_EVIDENCE" });
  });

  it("compares with the sealed bytes, never with digests the evidence states", async () => {
    // Evidence the run did keep, but whose digest is not the sealed one: refused, not trusted.
    const otherDigest = evidence(
      packageChange("@ekklesia/ui", { integrity: integrity(Buffer.from("tampered")) }),
    );
    await expect(
      inspect(standInNpm(releasePending), { evidence: otherDigest }),
    ).rejects.toMatchObject({
      code: "INVALID_EVIDENCE",
      message: "The staging evidence lists a package the release did not seal, or wrongly.",
    });
  });

  it("refuses another release, another train, another stage and a package the release did not seal", async () => {
    const npm = standInNpm(releasePending);
    const refusedManifest = async (change: (value: Record<string, unknown>) => void) =>
      expect(inspect(npm, { manifest: manifest(change) })).rejects.toMatchObject({
        code: "INVALID_MANIFEST",
      });
    // Another repository's release, an incomplete train, a foreign package, a package twice.
    await refusedManifest((value) => {
      value.repository = "Someone/Ekklesia";
    });
    await refusedManifest((value) => {
      value.packages = (value.packages as unknown[]).slice(1);
    });
    await refusedManifest(packageChange("@ekklesia/ui", { name: "@someone/ui" }));
    await refusedManifest((value) => {
      const packages = value.packages as unknown[];
      value.packages = [...packages.slice(1), packages[1]];
    });
    await refusedManifest((value) => {
      value.assets = [];
    });

    const refusedEvidence = async (change: (value: Record<string, unknown>) => void) =>
      expect(inspect(npm, { evidence: evidence(change) })).rejects.toMatchObject({
        code: "INVALID_EVIDENCE",
      });
    // Evidence of another version, commit or train.
    for (const field of ["version", "revision", "manifestSha256"]) {
      await refusedEvidence((value) => {
        const train = value.packageTrain as Record<string, string>;
        train[field] = `${train[field]}0`;
      });
    }
    // A package of no release here, one recorded twice, a malformed stage, a staged one with none.
    await refusedEvidence(packageChange("@ekklesia/ui", { name: "left-pad" }));
    await refusedEvidence((value) => {
      const packages = value.packages as unknown[];
      value.packages = [...packages, packages[0]];
    });
    await refusedEvidence(packageChange("@ekklesia/ui", { stageId: "not-a-stage" }));
    await refusedEvidence(packageChange("@ekklesia/ui", { stageId: undefined }));
    await refusedEvidence((value) => {
      value.packages = [];
    });
  });

  it("inspects npm itself, never a registry the evidence names", async () => {
    const calls: string[][] = [];
    const foreign = evidence((value) => {
      value.registry = "https://registry.example/";
    });
    await expect(
      inspect(standInNpm(releasePending, calls), { evidence: foreign }),
    ).rejects.toMatchObject({
      code: "INVALID_EVIDENCE",
      message: "The staging evidence was not staged on https://registry.npmjs.org/.",
    });
    expect(calls).toEqual([]);
  });

  it("says to sign in when npm refuses", async () => {
    const signedOut: MaintainerNpm = async () => ({
      exitCode: 1,
      stderr:
        "npm error code E401\nnpm error 401 Unauthorized - GET https://registry.npmjs.org/-/stage\n",
      stdout: "",
    });
    await expect(inspect(signedOut)).rejects.toThrow(
      "npm stage list failed (E401). Sign in to npm as yourself (npm login) and run it again.",
    );
  });

  it("takes the two files with the run summary's SHA-256s, and nothing that approves or names a registry", async () => {
    const required = [
      "--manifest",
      "ekklesia-release-manifest.json",
      "--manifest-sha256",
      "A".repeat(64),
      "--evidence",
      "staging-evidence.json",
      "--evidence-sha256",
      "b".repeat(64),
    ];
    expect(parseInspectArguments(required)).toEqual({
      evidence: "staging-evidence.json",
      evidenceSha256: "b".repeat(64),
      manifest: "ekklesia-release-manifest.json",
      manifestSha256: "a".repeat(64),
    });
    for (const argv of [
      [],
      ["--evidence", "a.json"],
      required.slice(0, 6),
      [...required, "--approve", "yes"],
      [...required, "--registry", "https://registry.example/"],
      [...required, "--evidence", "b.json"],
    ]) {
      expect(() => parseInspectArguments(argv), argv.join(" ")).toThrow();
    }
    // The tool's own source never names an approving or rejecting command.
    const source = await readFile(new URL("../scripts/inspect-staged.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/["']stage["'],\s*["'](?:approve|reject|publish)["']/u);
    expect(source).not.toMatch(/\/-\/stage|fetch\(|method:/u);
  });
});
