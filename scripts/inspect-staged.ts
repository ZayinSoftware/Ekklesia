import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { STAGING_EVIDENCE_FORMAT } from "./publish-package-train.ts";

/**
 * The maintainer's attended inspection of a release's staged packages (ADR 0108 §9), steps 2 and 3
 * of the procedure in `docs/development/releases.md`: list the pending submissions on npm, download
 * each one of the release's packages, and compare its sha512 with what the release sealed. Run it
 * signed in to npm as yourself (`npm login`), with the staging evidence from the release's draft or
 * run summary:
 *
 *   node scripts/inspect-staged.ts --evidence staging-evidence.json [--npm-cli <npm-cli.js>]
 *
 * It runs only `npm stage list` and `npm stage download`, with your own npm configuration, against
 * the registry the evidence names. It **never approves or rejects** anything: it says, for each
 * submission, whether it is this release's own, with the sealed bytes, and so may be approved, or
 * must be rejected. Approving and rejecting stay yours, on npmjs.com or with `npm stage approve` and
 * `npm stage reject`, with two-factor authentication.
 */

const execFileAsync = promisify(execFile);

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
  readonly code: "INVALID_OPTIONS" | "INVALID_EVIDENCE" | "NPM_FAILED";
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

interface ExpectedPackage {
  readonly name: string;
  readonly version: string;
  readonly integrity: string;
  readonly stageId: string | undefined;
  readonly staged: boolean;
}

function readEvidence(evidence: unknown): {
  version: string;
  registry: string;
  packages: Map<string, ExpectedPackage>;
} {
  if (!isRecord(evidence) || evidence.stagingEvidence !== STAGING_EVIDENCE_FORMAT) {
    throw new InspectionError("INVALID_EVIDENCE", "The file is not a release's staging evidence.");
  }
  const train = isRecord(evidence.packageTrain) ? evidence.packageTrain : {};
  const version = train.version;
  const registry = evidence.registry;
  if (typeof version !== "string" || typeof registry !== "string") {
    throw new InspectionError(
      "INVALID_EVIDENCE",
      "The staging evidence names no version or registry.",
    );
  }
  let url: URL;
  try {
    url = new URL(registry);
  } catch {
    throw new InspectionError("INVALID_EVIDENCE", "The staging evidence names no registry URL.");
  }
  if (url.protocol !== "https:" && url.hostname !== "127.0.0.1" && url.hostname !== "localhost") {
    throw new InspectionError(
      "INVALID_EVIDENCE",
      "The staging evidence names a registry not reached over HTTPS.",
    );
  }
  const packages = new Map<string, ExpectedPackage>();
  for (const entry of Array.isArray(evidence.packages) ? evidence.packages : []) {
    if (
      !isRecord(entry) ||
      typeof entry.name !== "string" ||
      !/^@ekklesia\/[a-z0-9-]+$/u.test(entry.name) ||
      entry.version !== version ||
      typeof entry.integrity !== "string" ||
      packages.has(entry.name)
    ) {
      throw new InspectionError(
        "INVALID_EVIDENCE",
        "The staging evidence lists a package wrongly.",
      );
    }
    const stageId =
      typeof entry.stageId === "string" && STAGE_ID.test(entry.stageId) ? entry.stageId : undefined;
    packages.set(entry.name, {
      integrity: entry.integrity,
      name: entry.name,
      stageId,
      staged: entry.state === "staged",
      version,
    });
  }
  if (packages.size === 0) {
    throw new InspectionError("INVALID_EVIDENCE", "The staging evidence lists no packages.");
  }
  return { packages, registry, version };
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

/** Lists, downloads and compares; approves and rejects nothing. */
export async function inspectStaged(options: {
  readonly evidence: unknown;
  readonly npm: MaintainerNpm;
}): Promise<Inspection> {
  const { packages, registry, version } = readEvidence(options.evidence);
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
  "Usage: node scripts/inspect-staged.ts --evidence <staging evidence> [--npm-cli <npm-cli.js>]";

export function parseInspectArguments(argv: readonly string[]): {
  evidence: string;
  npmCli?: string;
} {
  const values: Record<string, string> = {};
  for (let index = 0; index < argv.length; index += 2) {
    const key = { "--evidence": "evidence", "--npm-cli": "npmCli" }[argv[index] ?? ""];
    const value = argv[index + 1];
    if (key === undefined || value === undefined || value.startsWith("--") || key in values) {
      throw new InspectionError("INVALID_OPTIONS", USAGE);
    }
    values[key] = value;
  }
  if (values.evidence === undefined) throw new InspectionError("INVALID_OPTIONS", USAGE);
  return {
    evidence: values.evidence,
    ...(values.npmCli === undefined ? {} : { npmCli: values.npmCli }),
  };
}

/** Exit codes: 0 every pending submission of the release may be approved, 1 something needs a
 * decision or failed, 64 usage. */
async function main(argv: readonly string[]): Promise<number> {
  try {
    const options = parseInspectArguments(argv);
    let evidence: unknown;
    try {
      evidence = JSON.parse(await readFile(options.evidence, "utf8"));
    } catch {
      throw new InspectionError(
        "INVALID_EVIDENCE",
        "The staging evidence could not be read as JSON.",
      );
    }
    const inspection = await inspectStaged({
      evidence,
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
