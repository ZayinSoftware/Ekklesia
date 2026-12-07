import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { PUBLIC_PACKAGES } from "./package-release.ts";
import { STAGING_EVIDENCE_FORMAT } from "./publish-package-train.ts";

/**
 * The maintainer's attended inspection of a release's staged packages (ADR 0108 §9), steps 2 and 3
 * of the procedure in `docs/development/releases.md`: list the pending submissions on npm, download
 * each one of the release's packages, and compare its sha512 with what the release sealed. Run it
 * signed in to npm as yourself (`npm login`), with the release manifest and the staging evidence
 * from the release's draft, and the SHA-256 of each as the run's summary states them:
 *
 *   node scripts/inspect-staged.ts --manifest ekklesia-release-manifest.json \
 *     --manifest-sha256 <the run summary's> --evidence staging-evidence.json \
 *     --evidence-sha256 <the run summary's> [--npm-cli <npm-cli.js>]
 *
 * The draft can be changed by anyone with Write, so nothing in it is trusted until it matches the
 * run's summary, which only the run itself wrote. The sealed bytes come from the release manifest,
 * which must be Ekklesia's release of exactly its public train; the stage IDs from the evidence,
 * which must be that release's. Both are inspected on npm itself, never a registry a file names.
 *
 * It runs only `npm stage list` and `npm stage download`, with your own npm configuration. It
 * **never approves or rejects** anything: it says, for each submission, whether it is this
 * release's own, with the sealed bytes, and so may be approved, or must be rejected. Approving and
 * rejecting stay yours, on npmjs.com or with `npm stage approve` and `npm stage reject`, with
 * two-factor authentication.
 */

const execFileAsync = promisify(execFile);

/** Where Ekklesia's packages are published, and so the only registry the command line inspects. */
export const NPM_REGISTRY = "https://registry.npmjs.org/";
/** The repository whose releases these are. */
export const RELEASE_REPOSITORY = "ZayinSoftware/Ekklesia";
/** The release manifest's format (`RELEASE_MANIFEST_FORMAT` in scripts/release.ts). */
const RELEASE_MANIFEST_FORMAT = 1;
/** The package train's manifest, which the release manifest seals by SHA-256. */
const TRAIN_MANIFEST = "ekklesia-package-train.json";

export type Verdict =
  /** This release staged it (the evidence records its stage ID) and its bytes are the sealed ones. */
  | "approve"
  /** A submission of this release's version that is not the one the evidence records, or whose bytes
   * differ: reject it (and, if this release had staged it, name the package in `restage`). */
  | "reject"
  /** Another version of a release package: not this release's to decide. */
  | "other-version";

export interface Inspected {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly stagedAt: string;
  readonly stagedBy: string;
  /** The downloaded tarball's sha512, or `undefined` when it was not downloaded. */
  readonly integrity: string | undefined;
  readonly verdict: Verdict;
  readonly reason: string;
}

export interface Inspection {
  readonly version: string;
  readonly registry: string;
  readonly submissions: readonly Inspected[];
  /** Packages the evidence says are staged that npm no longer lists as pending: approved, rejected,
   * or expired. */
  readonly notPending: readonly string[];
  /** Every pending submission of the release's version is its own, with the sealed bytes, and
   * every package the evidence says is staged is pending. */
  readonly clean: boolean;
}

export class InspectionError extends Error {
  readonly code: "INVALID_OPTIONS" | "INVALID_MANIFEST" | "INVALID_EVIDENCE" | "NPM_FAILED";
  constructor(code: InspectionError["code"], message: string) {
    super(message);
    this.name = "InspectionError";
    this.code = code;
  }
}

/** Runs npm as the maintainer: their own configuration and login, in `cwd`. */
export type MaintainerNpm = (
  args: readonly string[],
  cwd: string,
) => Promise<{
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}>;

/** `environment` is the maintainer's own unless a test gives one. */
export function maintainerNpm(
  npmCli?: string,
  environment: NodeJS.ProcessEnv = process.env,
): MaintainerNpm {
  const [command, prefix] = npmCli === undefined ? ["npm", []] : [process.execPath, [npmCli]];
  return async (args, cwd) => {
    try {
      const { stdout, stderr } = await execFileAsync(command, [...prefix, ...args], {
        cwd,
        env: environment,
        maxBuffer: 64 << 20,
      });
      return { exitCode: 0, stderr, stdout };
    } catch (error) {
      const failure = error as {
        code?: unknown;
        stdout?: unknown;
        stderr?: unknown;
      };
      return {
        exitCode: typeof failure.code === "number" ? failure.code : 1,
        stderr: String(failure.stderr ?? ""),
        stdout: String(failure.stdout ?? ""),
      };
    }
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const STAGE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const HEX40 = /^[0-9a-f]{40}$/u;
const HEX64 = /^[0-9a-f]{64}$/u;
const INTEGRITY = /^sha512-[A-Za-z0-9+/]{86}==$/u;

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

interface ExpectedPackage {
  readonly name: string;
  readonly version: string;
  /** The sealed tarball's sha512, from the release manifest. */
  readonly integrity: string;
  /** From the staging evidence: the submission this release staged, if any. */
  readonly stageId: string | undefined;
  readonly staged: boolean;
}

interface SealedRelease {
  readonly version: string;
  readonly commit: string;
  readonly trainSha256: string;
  readonly packages: ReadonlyMap<string, string>;
}

/**
 * The release manifest, once its bytes are the ones the run sealed: Ekklesia's release, of exactly
 * its public train, each package once with its sha512.
 */
export function sealedRelease(bytes: Uint8Array, expectedSha256: string): SealedRelease {
  const refused = (message: string) => new InspectionError("INVALID_MANIFEST", message);
  if (!HEX64.test(expectedSha256)) {
    throw refused("The release manifest's SHA-256 from the run's summary is not a SHA-256.");
  }
  if (sha256(bytes) !== expectedSha256) {
    throw refused(
      "The release manifest is not the one the run sealed: its SHA-256 is not the run summary's.",
    );
  }
  let manifest: unknown;
  try {
    manifest = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    throw refused("The release manifest is not JSON.");
  }
  if (
    !isRecord(manifest) ||
    manifest.releaseManifest !== RELEASE_MANIFEST_FORMAT ||
    manifest.repository !== RELEASE_REPOSITORY ||
    typeof manifest.version !== "string" ||
    manifest.tag !== `v${manifest.version}` ||
    typeof manifest.commit !== "string" ||
    !HEX40.test(manifest.commit)
  ) {
    throw refused(`The file is not a release manifest of ${RELEASE_REPOSITORY}.`);
  }
  const version = manifest.version;
  const train = (Array.isArray(manifest.assets) ? manifest.assets : []).filter(
    (asset) => isRecord(asset) && asset.name === TRAIN_MANIFEST,
  );
  const trainSha256 = isRecord(train[0]) ? train[0].sha256 : undefined;
  if (train.length !== 1 || typeof trainSha256 !== "string" || !HEX64.test(trainSha256)) {
    throw refused(`The release manifest does not seal ${TRAIN_MANIFEST} once.`);
  }
  const packages = new Map<string, string>();
  for (const entry of Array.isArray(manifest.packages) ? manifest.packages : []) {
    if (
      !isRecord(entry) ||
      typeof entry.name !== "string" ||
      entry.version !== version ||
      typeof entry.integrity !== "string" ||
      !INTEGRITY.test(entry.integrity) ||
      packages.has(entry.name)
    ) {
      throw refused("The release manifest lists a package wrongly.");
    }
    packages.set(entry.name, entry.integrity);
  }
  const expectedNames = PUBLIC_PACKAGES.map((entry) => entry.name);
  if (packages.size !== expectedNames.length || expectedNames.some((name) => !packages.has(name))) {
    throw refused(
      `The release manifest does not seal exactly the ${expectedNames.length} public packages, each once.`,
    );
  }
  return { commit: manifest.commit, packages, trainSha256, version };
}

/**
 * The staging evidence, once its bytes are the ones the run kept, and only as that release's: its
 * train, its registry, and none but its packages, each at its sealed sha512. The sealed sha512 is
 * the manifest's; the evidence adds only which submission the release staged.
 */
export function stagedPackages(
  bytes: Uint8Array,
  expectedSha256: string,
  sealed: SealedRelease,
  registry: string,
): Map<string, ExpectedPackage> {
  const refused = (message: string) => new InspectionError("INVALID_EVIDENCE", message);
  if (!HEX64.test(expectedSha256)) {
    throw refused("The staging evidence's SHA-256 from the run's summary is not a SHA-256.");
  }
  if (sha256(bytes) !== expectedSha256) {
    throw refused(
      "The staging evidence is not the one the run kept: its SHA-256 is not the run summary's.",
    );
  }
  let evidence: unknown;
  try {
    evidence = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    throw refused("The staging evidence is not JSON.");
  }
  if (!isRecord(evidence) || evidence.stagingEvidence !== STAGING_EVIDENCE_FORMAT) {
    throw refused("The file is not a release's staging evidence.");
  }
  const train = isRecord(evidence.packageTrain) ? evidence.packageTrain : {};
  if (
    train.version !== sealed.version ||
    train.revision !== sealed.commit ||
    train.manifestSha256 !== sealed.trainSha256
  ) {
    throw refused("The staging evidence is for another release or package train.");
  }
  if (evidence.registry !== registry) {
    throw refused(`The staging evidence was not staged on ${registry}.`);
  }
  const packages = new Map<string, ExpectedPackage>();
  for (const [name, integrity] of sealed.packages) {
    packages.set(name, {
      integrity,
      name,
      stageId: undefined,
      staged: false,
      version: sealed.version,
    });
  }
  const recorded = new Set<string>();
  for (const entry of Array.isArray(evidence.packages) ? evidence.packages : []) {
    const name = isRecord(entry) ? entry.name : undefined;
    const expected = typeof name === "string" ? packages.get(name) : undefined;
    if (
      !isRecord(entry) ||
      expected === undefined ||
      recorded.has(expected.name) ||
      entry.version !== sealed.version ||
      entry.integrity !== expected.integrity ||
      (entry.state !== "staged" && entry.state !== "published") ||
      (entry.stageId !== undefined &&
        (typeof entry.stageId !== "string" || !STAGE_ID.test(entry.stageId))) ||
      (entry.state === "staged" && entry.stageId === undefined)
    ) {
      throw refused("The staging evidence lists a package the release did not seal, or wrongly.");
    }
    recorded.add(expected.name);
    packages.set(expected.name, {
      ...expected,
      stageId: entry.stageId as string | undefined,
      staged: entry.state === "staged",
    });
  }
  if (recorded.size === 0) throw refused("The staging evidence lists no packages.");
  return packages;
}

function npmFailure(what: string, result: { stderr: string }): InspectionError {
  const code = /^npm error code (E[0-9A-Z]+)/mu.exec(result.stderr)?.[1];
  const hint =
    code === "E401" || code === "ENEEDAUTH"
      ? " Sign in to npm as yourself (npm login) and run it again."
      : "";
  return new InspectionError(
    "NPM_FAILED",
    `npm ${what} failed${code === undefined ? "" : ` (${code})`}.${hint}`,
  );
}

/**
 * Lists, downloads and compares; approves and rejects nothing. The manifest and the evidence are the
 * draft's files, each checked against the SHA-256 the run's summary states.
 */
export async function inspectStaged(options: {
  readonly manifest: Uint8Array;
  readonly manifestSha256: string;
  readonly evidence: Uint8Array;
  readonly evidenceSha256: string;
  readonly npm: MaintainerNpm;
  /** Tests only, for the npm staging shim. The command line always inspects `NPM_REGISTRY`. */
  readonly registry?: string;
}): Promise<Inspection> {
  const registry = options.registry ?? NPM_REGISTRY;
  const sealed = sealedRelease(options.manifest, options.manifestSha256);
  const packages = stagedPackages(options.evidence, options.evidenceSha256, sealed, registry);
  const { version } = sealed;
  const listed = await options.npm(
    ["stage", "list", "--json", "--registry", registry],
    process.cwd(),
  );
  if (listed.exitCode !== 0) throw npmFailure("stage list", listed);
  let items: unknown;
  try {
    items = JSON.parse(listed.stdout);
  } catch {
    throw new InspectionError("NPM_FAILED", "npm stage list reported nothing readable.");
  }
  if (!Array.isArray(items))
    throw new InspectionError("NPM_FAILED", "npm stage list reported no list.");

  const scratch = await mkdtemp(path.join(tmpdir(), "ekklesia-inspect-staged-"));
  const submissions: Inspected[] = [];
  const pendingIds = new Set<string>();
  try {
    for (const item of items) {
      if (!isRecord(item)) continue;
      const name = String(item.packageName ?? "");
      const expected = packages.get(name);
      if (expected === undefined) continue;
      if (item.status !== undefined && item.status !== "pending") continue;
      const id = String(item.id ?? "");
      if (!STAGE_ID.test(id)) {
        throw new InspectionError(
          "NPM_FAILED",
          `npm stage list named a malformed stage ID for ${name}.`,
        );
      }
      pendingIds.add(id);
      const base = {
        id,
        name,
        stagedAt: String(item.createdAt ?? ""),
        stagedBy: item.actorType
          ? `${String(item.actor ?? "")} (${String(item.actorType)})`
          : String(item.actor ?? ""),
        version: String(item.version ?? ""),
      };
      if (base.version !== version) {
        submissions.push({
          ...base,
          integrity: undefined,
          reason: `version ${base.version}, not this release's ${version}`,
          verdict: "other-version",
        });
        continue;
      }
      const directory = path.join(scratch, id);
      await mkdir(directory);
      const downloaded = await options.npm(
        ["stage", "download", id, "--registry", registry],
        directory,
      );
      if (downloaded.exitCode !== 0) throw npmFailure(`stage download ${id}`, downloaded);
      const files = (await readdir(directory)).filter((file) => file.endsWith(`-${id}.tgz`));
      if (files.length !== 1) {
        throw new InspectionError("NPM_FAILED", `npm stage download ${id} left no tarball.`);
      }
      const bytes = await readFile(path.join(directory, files[0] as string));
      const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
      const recorded = expected.stageId === id;
      const same = integrity === expected.integrity;
      submissions.push({
        ...base,
        integrity,
        reason: !same
          ? "its bytes are not the ones the release sealed"
          : recorded
            ? "this release staged it, with the sealed bytes"
            : "this release did not stage it (its evidence records another stage, or none)",
        verdict: recorded && same ? "approve" : "reject",
      });
    }
  } finally {
    await rm(scratch, { force: true, recursive: true });
  }
  const notPending = [...packages.values()]
    .filter(
      (entry) => entry.staged && (entry.stageId === undefined || !pendingIds.has(entry.stageId)),
    )
    .map((entry) => entry.name);
  const clean =
    notPending.length === 0 &&
    submissions.every((entry) => entry.verdict === "approve" || entry.verdict === "other-version");
  return { clean, notPending, registry, submissions, version };
}

export function report(inspection: Inspection): string[] {
  const lines = [`Release ${inspection.version}, staged on ${inspection.registry}:`];
  if (inspection.submissions.length === 0)
    lines.push("  No pending submission of the release's packages.");
  for (const entry of inspection.submissions) {
    const action =
      entry.verdict === "approve"
        ? "APPROVE"
        : entry.verdict === "reject"
          ? "REJECT"
          : "NOT THIS RELEASE";
    lines.push(`  ${action}  ${entry.name}@${entry.version}  stage ${entry.id}`);
    lines.push(`           ${entry.reason}`);
    if (entry.integrity !== undefined) lines.push(`           sha512 ${entry.integrity}`);
    lines.push(`           staged ${entry.stagedAt} by ${entry.stagedBy}`);
  }
  for (const name of inspection.notPending) {
    lines.push(`  ${name}: the evidence says it is staged, but npm lists it as pending no more`);
  }
  lines.push(
    inspection.clean
      ? "Every pending submission of this release is its own, with the sealed bytes."
      : "Something here needs your decision before the release is run again. Nothing was approved or rejected.",
  );
  return lines;
}

const USAGE =
  "Usage: node scripts/inspect-staged.ts --manifest <release manifest> --manifest-sha256 <the run summary's> --evidence <staging evidence> --evidence-sha256 <the run summary's> [--npm-cli <npm-cli.js>]";

const INSPECT_OPTIONS: Readonly<Record<string, string>> = Object.freeze({
  "--evidence": "evidence",
  "--evidence-sha256": "evidenceSha256",
  "--manifest": "manifest",
  "--manifest-sha256": "manifestSha256",
  "--npm-cli": "npmCli",
});

export function parseInspectArguments(argv: readonly string[]): {
  manifest: string;
  manifestSha256: string;
  evidence: string;
  evidenceSha256: string;
  npmCli?: string;
} {
  const values: Record<string, string> = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index] ?? "";
    const key = Object.hasOwn(INSPECT_OPTIONS, flag) ? INSPECT_OPTIONS[flag] : undefined;
    const value = argv[index + 1];
    if (key === undefined || value === undefined || value.startsWith("--") || key in values) {
      throw new InspectionError("INVALID_OPTIONS", USAGE);
    }
    values[key] = value;
  }
  const { evidence, evidenceSha256, manifest, manifestSha256, npmCli } = values;
  if (
    manifest === undefined ||
    manifestSha256 === undefined ||
    evidence === undefined ||
    evidenceSha256 === undefined
  ) {
    throw new InspectionError("INVALID_OPTIONS", USAGE);
  }
  return {
    evidence,
    evidenceSha256: evidenceSha256.toLowerCase(),
    manifest,
    manifestSha256: manifestSha256.toLowerCase(),
    ...(npmCli === undefined ? {} : { npmCli }),
  };
}

/** Exit codes: 0 every pending submission of the release may be approved, 1 something needs a
 * decision or failed, 64 usage. */
async function main(argv: readonly string[]): Promise<number> {
  try {
    const options = parseInspectArguments(argv);
    const read = async (file: string, code: "INVALID_MANIFEST" | "INVALID_EVIDENCE") => {
      try {
        return await readFile(file);
      } catch {
        throw new InspectionError(
          code,
          code === "INVALID_MANIFEST"
            ? "The release manifest could not be read."
            : "The staging evidence could not be read.",
        );
      }
    };
    const inspection = await inspectStaged({
      evidence: await read(options.evidence, "INVALID_EVIDENCE"),
      evidenceSha256: options.evidenceSha256,
      manifest: await read(options.manifest, "INVALID_MANIFEST"),
      manifestSha256: options.manifestSha256,
      npm: maintainerNpm(options.npmCli),
    });
    for (const line of report(inspection)) process.stdout.write(`${line}\n`);
    return inspection.clean ? 0 : 1;
  } catch (error) {
    if (error instanceof InspectionError) {
      process.stderr.write(`${error.message}\n`);
      return error.code === "INVALID_OPTIONS" ? 64 : 1;
    }
    process.stderr.write("The inspection failed unexpectedly.\n");
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
