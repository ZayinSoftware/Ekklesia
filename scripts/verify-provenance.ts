import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import {
  GITHUB_ACTIONS_ISSUER,
  GITHUB_HOSTED,
  RELEASE_REF,
  RELEASE_TRIGGER,
  RELEASE_WORKFLOW,
  signerOf,
} from "../deploy/scripts/release-authorization.mjs";
import { PUBLIC_PACKAGES } from "./package-release.ts";
import {
  normalizeRegistry,
  PublicationError,
  registryReader,
  STAGING_EVIDENCE_FORMAT,
  type StagingRun,
  serializeJson,
} from "./publish-package-train.ts";

/**
 * Verifies the npm provenance of every package of one release (ADR 0108 §6), read-only and with no
 * credential. It is the `verify` job's provenance check: a release whose packages are not proven to
 * come from this repository's release workflow on `main`, at the release's base commit, in the run
 * that staged them, moves no dist-tag and is never authorized.
 *
 *   node scripts/verify-provenance.ts --release-manifest <ekklesia-release-manifest.json> \
 *     --release-manifest-sha256 <hex> --evidence <staging evidence> --registry <npm registry URL> \
 *     --npm-cli <the pinned npm's bin/npm-cli.js> --out <provenance record>
 *
 * For each package the release manifest lists, it reads the registry anonymously and requires:
 *
 * - the version's `dist.integrity` to be the sealed tarball's sha512, and its `dist.attestations` to
 *   name the registry's own attestations of that version, with SLSA provenance;
 * - exactly one SLSA provenance bundle, which the Sigstore libraries inside the pinned npm verify:
 *   its signature, its certificate's chain to Sigstore's certificate authority and the certificate
 *   transparency log, and its entry in the transparency log, against Sigstore's public-good trust
 *   root as the pinned npm's TUF client bootstraps and renews it;
 * - the certificate's identity: issuer `https://token.actions.githubusercontent.com`, signer
 *   `<repository>/.github/workflows/release.yml@refs/heads/main`, and every GitHub workflow extension
 *   Fulcio wrote into it (repository and owner by name and numeric ID, ref, commit, trigger,
 *   GitHub-hosted runner, and the run). These come from the verified certificate, never from fields
 *   the signer wrote;
 * - the statement to agree: its subject is the package's purl with the sealed sha512, and its
 *   provenance names this repository, the workflow, `refs/heads/main`, the base commit and the run
 *   the staging evidence recorded for that package.
 *
 * Then `npm audit signatures`, run by the pinned npm over a scratch installation of exactly these
 * versions (no lifecycle script runs), must pass and must list every package with a verified
 * attestation. Only then does it write the provenance record, which the release authorization binds
 * (§19, requirement 4). Anything missing or different fails, with nothing to skip or weaken it.
 */

const execFileAsync = promisify(execFile);

export const PROVENANCE_RECORD_FORMAT = 1;
export const IN_TOTO_PAYLOAD_TYPE = "application/vnd.in-toto+json";
export const IN_TOTO_STATEMENT_V1 = "https://in-toto.io/Statement/v1";
export const SLSA_PROVENANCE_V1 = "https://slsa.dev/provenance/v1";
export const GITHUB_WORKFLOW_BUILD_TYPE =
  "https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1";
/** The issuer of every GitHub Actions signing certificate, as the release authorization pins it. */
export { GITHUB_ACTIONS_ISSUER };
/** The name of the release manifest in the release's artifacts (`scripts/release.ts`). */
export const RELEASE_MANIFEST_FILE = "ekklesia-release-manifest.json";

/** Who may have built a release: one repository's one workflow, on `main`, started by hand. */
export interface ReleaseIdentity {
  readonly server: string;
  /** `Owner/Repository`, as GitHub spells it. */
  readonly repository: string;
  /** GitHub's numeric IDs: a renamed, transferred or re-created repository has others. */
  readonly repositoryId: string;
  readonly ownerId: string;
  readonly workflowPath: string;
  readonly ref: string;
  readonly trigger: string;
  readonly runner: string;
}

/**
 * A release workflow's identity, from the one definition the release authorization pins
 * (`deploy/scripts/release-authorization.mjs`, ADR 0108 §18): the repository's numeric IDs, its
 * workflow, `main`, a start by hand and a GitHub-hosted runner. A repository it does not pin is
 * refused. A change to any of them is a reviewed change to that file.
 */
export function releaseIdentity(repository: string): ReleaseIdentity {
  const signer = signerOf(repository);
  return Object.freeze({
    ownerId: signer.ownerId,
    ref: RELEASE_REF,
    repository,
    repositoryId: signer.repositoryId,
    runner: GITHUB_HOSTED,
    server: "https://github.com",
    trigger: RELEASE_TRIGGER,
    workflowPath: RELEASE_WORKFLOW,
  });
}

/** Ekklesia's release workflow (ADR 0108 §6 and §18), the one whose packages npm carries. */
export const EKKLESIA_RELEASE_IDENTITY: ReleaseIdentity = releaseIdentity("ZayinSoftware/Ekklesia");

/** The certificate identity the workflow's signing certificate must carry. */
export function signerIdentity(identity: ReleaseIdentity): string {
  return `${identity.server}/${identity.repository}/${identity.workflowPath}@${identity.ref}`;
}

export function runInvocationUri(identity: ReleaseIdentity, run: StagingRun): string {
  return `${identity.server}/${identity.repository}/actions/runs/${run.id}/attempts/${run.attempt}`;
}

/** npm's package URL for a version, as npm's own attestations name it. */
export function npmPurl(name: string, version: string): string {
  return `pkg:npm/${name.replace(/^@/u, "%40")}@${version}`;
}

/** `sha512-<base64>` → hex, or `undefined` for anything else. */
export function integrityHex(integrity: string): string | undefined {
  const match = /^sha512-([A-Za-z0-9+/]{86}==)$/u.exec(integrity);
  if (match === null) return undefined;
  const bytes = Buffer.from(match[1] as string, "base64");
  return bytes.length === 64 ? bytes.toString("hex") : undefined;
}

export type ProvenanceErrorCode =
  | "INVALID_OPTIONS"
  | "INVALID_RELEASE"
  | "INVALID_EVIDENCE"
  | "REGISTRY_UNAVAILABLE"
  | "VERIFIER_UNAVAILABLE"
  | "PROVENANCE_FAILED"
  | "AUDIT_FAILED";

export class ProvenanceError extends Error {
  readonly code: ProvenanceErrorCode;
  readonly problems: readonly string[];

  constructor(code: ProvenanceErrorCode, message: string, problems: readonly string[] = []) {
    super(message);
    this.name = "ProvenanceError";
    this.code = code;
    this.problems = problems;
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const COMMIT = /^[0-9a-f]{40}$/u;
const RELEASE_VERSION = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;
const RUN_NUMBER = /^[1-9]\d{0,19}$/u;

// ---------------------------------------------------------------------------------------------
// What the certificate must say
// ---------------------------------------------------------------------------------------------

/** Fulcio's certificate extensions for a GitHub Actions identity (Fulcio's OID registry). */
export const FULCIO_OID = Object.freeze({
  issuer: "1.3.6.1.4.1.57264.1.8",
  buildSignerUri: "1.3.6.1.4.1.57264.1.9",
  buildSignerDigest: "1.3.6.1.4.1.57264.1.10",
  runnerEnvironment: "1.3.6.1.4.1.57264.1.11",
  sourceRepositoryUri: "1.3.6.1.4.1.57264.1.12",
  sourceRepositoryDigest: "1.3.6.1.4.1.57264.1.13",
  sourceRepositoryRef: "1.3.6.1.4.1.57264.1.14",
  sourceRepositoryIdentifier: "1.3.6.1.4.1.57264.1.15",
  sourceRepositoryOwnerUri: "1.3.6.1.4.1.57264.1.16",
  sourceRepositoryOwnerIdentifier: "1.3.6.1.4.1.57264.1.17",
  buildConfigUri: "1.3.6.1.4.1.57264.1.18",
  buildConfigDigest: "1.3.6.1.4.1.57264.1.19",
  buildTrigger: "1.3.6.1.4.1.57264.1.20",
  runInvocationUri: "1.3.6.1.4.1.57264.1.21",
} as const);

/** What one build must be: the release's identity, its base commit, and the run that staged it. */
export interface ExpectedBuild {
  readonly identity: ReleaseIdentity;
  /** The release's base commit: `main` when the run started, the release commit's only parent. */
  readonly commit: string;
  readonly run: StagingRun;
}

/** Every Fulcio extension the signing certificate must carry, with its exact value. */
export function expectedCertificateExtensions(build: ExpectedBuild): Record<string, string> {
  const { identity } = build;
  const repositoryUri = `${identity.server}/${identity.repository}`;
  const owner = identity.repository.split("/")[0] ?? "";
  return {
    [FULCIO_OID.issuer]: GITHUB_ACTIONS_ISSUER,
    [FULCIO_OID.buildSignerUri]: signerIdentity(identity),
    [FULCIO_OID.buildSignerDigest]: build.commit,
    [FULCIO_OID.runnerEnvironment]: identity.runner,
    [FULCIO_OID.sourceRepositoryUri]: repositoryUri,
    [FULCIO_OID.sourceRepositoryDigest]: build.commit,
    [FULCIO_OID.sourceRepositoryRef]: identity.ref,
    [FULCIO_OID.sourceRepositoryIdentifier]: identity.repositoryId,
    [FULCIO_OID.sourceRepositoryOwnerUri]: `${identity.server}/${owner}`,
    [FULCIO_OID.sourceRepositoryOwnerIdentifier]: identity.ownerId,
    [FULCIO_OID.buildConfigUri]: signerIdentity(identity),
    [FULCIO_OID.buildConfigDigest]: build.commit,
    [FULCIO_OID.buildTrigger]: identity.trigger,
    [FULCIO_OID.runInvocationUri]: runInvocationUri(identity, build.run),
  };
}

/**
 * A Fulcio v2 extension's value, a DER UTF8String, as text; `undefined` when it is anything else.
 * (Fulcio's v1 extensions held raw text; each one this tool checks is a v2 extension.)
 */
export function derUtf8String(value: Uint8Array): string | undefined {
  if (value.length < 2 || value[0] !== 0x0c) return undefined;
  let length = value[1] as number;
  let offset = 2;
  if (length & 0x80) {
    const octets = length & 0x7f;
    if (octets < 1 || octets > 3 || value.length < 2 + octets) return undefined;
    length = 0;
    for (let index = 0; index < octets; index += 1) length = length * 256 + (value[2 + index] ?? 0);
    offset = 2 + octets;
    if (length < 0x80) return undefined;
  }
  if (offset + length !== value.length) return undefined;
  const text = Buffer.from(value.subarray(offset)).toString("utf8");
  return Buffer.from(text, "utf8").length === length ? text : undefined;
}

/** What a verified signing certificate says, as the Sigstore verifier returns it. */
export interface VerifiedSigner {
  readonly subjectAlternativeName: string | undefined;
  readonly issuer: string | undefined;
  /** Every extension of the certificate: its OID and the DER value inside its octet string. */
  readonly extensions: readonly {
    readonly oid: string;
    readonly value: Uint8Array;
  }[];
}

/** Every way a verified certificate is not the expected build's, or nothing. */
export function certificateProblems(signer: VerifiedSigner, build: ExpectedBuild): string[] {
  const problems: string[] = [];
  if (signer.subjectAlternativeName !== signerIdentity(build.identity)) {
    problems.push(
      `the certificate was issued to ${String(signer.subjectAlternativeName)}, not ${signerIdentity(build.identity)}`,
    );
  }
  if (signer.issuer !== GITHUB_ACTIONS_ISSUER) {
    problems.push(`the certificate's issuer is ${String(signer.issuer)}`);
  }
  for (const [oid, expected] of Object.entries(expectedCertificateExtensions(build))) {
    const found = signer.extensions.filter((extension) => extension.oid === oid);
    if (found.length !== 1) {
      problems.push(`the certificate has ${found.length} values for extension ${oid}, not one`);
      continue;
    }
    const actual = derUtf8String((found[0] as { value: Uint8Array }).value);
    if (actual !== expected) {
      problems.push(`the certificate's extension ${oid} is ${String(actual)}, not ${expected}`);
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------
// What the statement must say
// ---------------------------------------------------------------------------------------------

/** The package version and bytes a provenance statement must be about. */
export interface ExpectedSubject {
  readonly name: string;
  readonly version: string;
  /** The sealed tarball's sha512, as npm's `dist.integrity` states it. */
  readonly integrity: string;
}

function field(value: unknown, ...keys: readonly string[]): unknown {
  let current = value;
  for (const key of keys) current = isRecord(current) ? current[key] : undefined;
  return current;
}

/** Every way a provenance statement is not the expected build of the expected package, or nothing. */
export function statementProblems(
  statement: unknown,
  subject: ExpectedSubject,
  build: ExpectedBuild,
): string[] {
  const { identity } = build;
  const problems: string[] = [];
  const expect = (actual: unknown, wanted: string, what: string) => {
    if (actual !== wanted)
      problems.push(`the provenance's ${what} is ${String(actual)}, not ${wanted}`);
  };
  if (!isRecord(statement)) return ["the provenance is not an in-toto statement"];
  expect(statement._type, IN_TOTO_STATEMENT_V1, "statement type");
  expect(statement.predicateType, SLSA_PROVENANCE_V1, "predicate type");

  const subjects = Array.isArray(statement.subject) ? statement.subject : [];
  const hex = integrityHex(subject.integrity);
  if (subjects.length !== 1) {
    problems.push(`the provenance names ${subjects.length} subjects, not one`);
  } else {
    expect(field(subjects[0], "name"), npmPurl(subject.name, subject.version), "subject");
    const digest = field(subjects[0], "digest");
    if (hex === undefined || !isRecord(digest) || digest.sha512 !== hex) {
      problems.push("the provenance's subject is not the sealed tarball's sha512");
    }
  }

  const repositoryUri = `${identity.server}/${identity.repository}`;
  const definition = field(statement, "predicate", "buildDefinition");
  expect(field(definition, "buildType"), GITHUB_WORKFLOW_BUILD_TYPE, "build type");
  const workflow = field(definition, "externalParameters", "workflow");
  expect(field(workflow, "repository"), repositoryUri, "workflow repository");
  expect(field(workflow, "path"), identity.workflowPath, "workflow path");
  expect(field(workflow, "ref"), identity.ref, "workflow ref");
  const github = field(definition, "internalParameters", "github");
  expect(field(github, "event_name"), identity.trigger, "trigger");
  expect(field(github, "repository_id"), identity.repositoryId, "repository ID");
  expect(field(github, "repository_owner_id"), identity.ownerId, "owner ID");
  const dependencies = field(definition, "resolvedDependencies");
  if (!Array.isArray(dependencies) || dependencies.length !== 1) {
    problems.push("the provenance does not name exactly one source");
  } else {
    expect(field(dependencies[0], "uri"), `git+${repositoryUri}@${identity.ref}`, "source");
    expect(field(dependencies[0], "digest", "gitCommit"), build.commit, "source commit");
  }
  const details = field(statement, "predicate", "runDetails");
  expect(
    field(details, "builder", "id"),
    `https://github.com/actions/runner/${identity.runner}`,
    "builder",
  );
  expect(
    field(details, "metadata", "invocationId"),
    runInvocationUri(identity, build.run),
    "workflow run",
  );
  return problems;
}

// ---------------------------------------------------------------------------------------------
// The Sigstore libraries inside the pinned npm
// ---------------------------------------------------------------------------------------------

/** Verifies one Sigstore bundle, or throws. */
export interface BundleVerifier {
  verify(
    bundle: unknown,
    policy: { readonly identity: string; readonly issuer: string },
  ): VerifiedSigner;
}

/**
 * Where Sigstore's trust root comes from. A release always uses `tuf`: the root embedded in the
 * pinned npm, renewed through authenticated TUF updates from Sigstore's repository into a fresh
 * cache. `fixed` hands the verifier a trusted root directly; only tests use it, through this
 * library, and the command line has no way to.
 */
export type TrustRoot =
  | { readonly kind: "tuf"; readonly cachePath: string }
  | { readonly kind: "fixed"; readonly trustedRoot: unknown };

/** The pinned npm's directory, from its `bin/npm-cli.js`. */
export function npmRoot(npmCli: string): string {
  return path.dirname(path.dirname(path.resolve(npmCli)));
}

/**
 * The Sigstore verifier, loaded from the pinned npm's own dependencies and from nowhere else: a
 * library that resolves outside that npm's `node_modules` is refused.
 */
export async function pinnedSigstore(npmCli: string, trust: TrustRoot): Promise<BundleVerifier> {
  const root = await realpath(npmRoot(npmCli)).catch(() => {
    throw new ProvenanceError("VERIFIER_UNAVAILABLE", "The pinned npm could not be found.");
  });
  const modules = path.join(root, "node_modules") + path.sep;
  const require = createRequire(path.join(root, "package.json"));
  const load = async (name: string): Promise<Record<string, unknown>> => {
    let resolved: string;
    try {
      resolved = await realpath(require.resolve(name));
    } catch {
      throw new ProvenanceError("VERIFIER_UNAVAILABLE", `The pinned npm has no ${name}.`);
    }
    if (!resolved.startsWith(modules)) {
      throw new ProvenanceError(
        "VERIFIER_UNAVAILABLE",
        `${name} does not come from the pinned npm.`,
      );
    }
    return require(resolved) as Record<string, unknown>;
  };
  const bundleLibrary = await load("@sigstore/bundle");
  const verifyLibrary = await load("@sigstore/verify");
  type Signer = {
    identity?: {
      subjectAlternativeName?: string;
      extensions?: { issuer?: string };
      oids?: { oid?: { id?: number[] }; value?: Uint8Array }[];
    };
  };
  type Verifier = { verify(entity: unknown, policy: unknown): Signer };
  const bundleFromJSON = bundleLibrary.bundleFromJSON as (json: unknown) => unknown;
  const toSignedEntity = verifyLibrary.toSignedEntity as (bundle: unknown) => unknown;
  const toTrustMaterial = verifyLibrary.toTrustMaterial as (root: unknown) => unknown;
  const VerifierClass = verifyLibrary.Verifier as new (
    material: unknown,
    options: Record<string, number>,
  ) => Verifier;
  if (
    typeof bundleFromJSON !== "function" ||
    typeof toSignedEntity !== "function" ||
    typeof toTrustMaterial !== "function" ||
    typeof VerifierClass !== "function"
  ) {
    throw new ProvenanceError(
      "VERIFIER_UNAVAILABLE",
      "The pinned npm's Sigstore libraries are not the expected ones.",
    );
  }

  let trustedRoot: unknown;
  if (trust.kind === "tuf") {
    const tuf = await load("@sigstore/tuf");
    const getTrustedRoot = tuf.getTrustedRoot as (
      options: Record<string, unknown>,
    ) => Promise<unknown>;
    try {
      trustedRoot = await getTrustedRoot({
        cachePath: trust.cachePath,
        retry: { retries: 2 },
        timeout: 15_000,
      });
    } catch {
      throw new ProvenanceError(
        "VERIFIER_UNAVAILABLE",
        "Sigstore's trust root could not be obtained or renewed through TUF.",
      );
    }
  } else {
    const specs = await load("@sigstore/protobuf-specs");
    const fromJSON = (specs.TrustedRoot as { fromJSON?: (json: unknown) => unknown } | undefined)
      ?.fromJSON;
    if (typeof fromJSON !== "function") {
      throw new ProvenanceError(
        "VERIFIER_UNAVAILABLE",
        "The pinned npm cannot read a trusted root.",
      );
    }
    trustedRoot = fromJSON(trust.trustedRoot);
  }
  // One certificate transparency proof, one transparency-log entry and one timestamp, the defaults
  // stated so a library change cannot lower them.
  const verifier = new VerifierClass(toTrustMaterial(trustedRoot), {
    ctlogThreshold: 1,
    timestampThreshold: 1,
    tlogThreshold: 1,
  });
  return {
    verify(bundle, policy) {
      const signer = verifier.verify(toSignedEntity(bundleFromJSON(bundle)), {
        extensions: { issuer: policy.issuer },
        subjectAlternativeName: policy.identity,
      });
      return {
        extensions: (signer.identity?.oids ?? []).map((entry) => ({
          oid: (entry.oid?.id ?? []).join("."),
          value: entry.value ?? new Uint8Array(),
        })),
        issuer: signer.identity?.extensions?.issuer,
        subjectAlternativeName: signer.identity?.subjectAlternativeName,
      };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// One package's provenance
// ---------------------------------------------------------------------------------------------

/** The registry's path for a version's attestations: `@scope%2fname@version`. */
export function attestationsUrl(registry: string, name: string, version: string): string {
  return `${registry}-/npm/v1/attestations/${name.replace("/", "%2f")}@${version}`;
}

export interface VerifiedProvenance {
  readonly predicateType: typeof SLSA_PROVENANCE_V1;
  /** SHA-256 of the bundle exactly as `JSON.stringify` writes the object the registry served. */
  readonly bundleSha256: string;
  /** The bundle's entry in Sigstore's transparency log. */
  readonly transparencyLogIndex: string;
}

/**
 * Checks one version's attestations as the registry serves them, and returns what the record keeps.
 * `attestations` is the registry's document; `version` is the version's packument entry.
 */
export function checkProvenance(options: {
  readonly registry: string;
  readonly version: Readonly<Record<string, unknown>> | undefined;
  readonly attestations: unknown;
  readonly subject: ExpectedSubject;
  readonly build: ExpectedBuild;
  readonly verifier: BundleVerifier;
}): VerifiedProvenance {
  const { subject, build } = options;
  const label = `${subject.name}@${subject.version}`;
  const fail = (problems: readonly string[]): never => {
    throw new ProvenanceError("PROVENANCE_FAILED", `${label} has no valid provenance.`, problems);
  };
  if (options.version === undefined) fail(["the version is not published"]);
  const dist = field(options.version, "dist");
  if (field(dist, "integrity") !== subject.integrity) {
    fail(["the registry's integrity is not the sealed tarball's"]);
  }
  const declared = field(dist, "attestations", "url");
  let declaredPath: string | undefined;
  try {
    declaredPath = typeof declared === "string" ? new URL(declared).pathname : undefined;
  } catch {
    declaredPath = undefined;
  }
  const expectedPath = new URL(attestationsUrl(options.registry, subject.name, subject.version))
    .pathname;
  if (declaredPath === undefined || declaredPath.toLowerCase() !== expectedPath.toLowerCase()) {
    fail(["the registry names no attestations of this version"]);
  }
  if (field(dist, "attestations", "provenance", "predicateType") !== SLSA_PROVENANCE_V1) {
    fail(["the registry records no SLSA provenance for this version"]);
  }
  const entries = field(options.attestations, "attestations");
  const provenance = (Array.isArray(entries) ? entries : []).filter(
    (entry) => field(entry, "predicateType") === SLSA_PROVENANCE_V1,
  );
  if (provenance.length !== 1)
    fail([`the registry serves ${provenance.length} provenance bundles, not one`]);
  const bundle = field(provenance[0], "bundle");
  if (field(bundle, "dsseEnvelope", "payloadType") !== IN_TOTO_PAYLOAD_TYPE) {
    fail(["the provenance bundle holds no in-toto statement"]);
  }

  let signer: VerifiedSigner;
  try {
    signer = options.verifier.verify(bundle, {
      identity: signerIdentity(build.identity),
      issuer: GITHUB_ACTIONS_ISSUER,
    });
  } catch (error) {
    if (error instanceof ProvenanceError) throw error;
    const code = field(error, "code");
    return fail([
      `Sigstore verification failed${typeof code === "string" && /^[A-Z_]{3,40}$/u.test(code) ? ` (${code})` : ""}: the signature, certificate, transparency log or identity is not valid`,
    ]);
  }
  const certificate = certificateProblems(signer, build);
  if (certificate.length > 0) fail(certificate);

  let statement: unknown;
  try {
    statement = JSON.parse(
      Buffer.from(String(field(bundle, "dsseEnvelope", "payload")), "base64").toString("utf8"),
    );
  } catch {
    statement = undefined;
  }
  const statementIssues = statementProblems(statement, subject, build);
  if (statementIssues.length > 0) fail(statementIssues);

  const logIndex = field(bundle, "verificationMaterial", "tlogEntries");
  const index = Array.isArray(logIndex) ? field(logIndex[0], "logIndex") : undefined;
  return {
    bundleSha256: createHash("sha256").update(JSON.stringify(bundle)).digest("hex"),
    predicateType: SLSA_PROVENANCE_V1,
    transparencyLogIndex:
      typeof index === "string" || typeof index === "number" ? String(index) : "",
  };
}

// ---------------------------------------------------------------------------------------------
// npm audit signatures
// ---------------------------------------------------------------------------------------------

export type NpmRunner = (
  args: readonly string[],
  options: {
    readonly cwd: string;
    readonly env: Readonly<Record<string, string>>;
  },
) => Promise<{ readonly stdout: string; readonly exitCode: number }>;

/** Runs the pinned npm with this Node, and never throws for a non-zero exit. */
export function pinnedNpmRunner(npmCli: string): NpmRunner {
  return async (args, options) => {
    try {
      const { stdout } = await execFileAsync(process.execPath, [npmCli, ...args], {
        cwd: options.cwd,
        env: options.env,
        maxBuffer: 32 << 20,
      });
      return { exitCode: 0, stdout };
    } catch (error) {
      const code = field(error, "code");
      return {
        exitCode: typeof code === "number" ? code : 1,
        stdout: String(field(error, "stdout") ?? ""),
      };
    }
  };
}

/** Every reason `npm audit signatures --json --include-attestations` output is not a pass for
 * these packages, or nothing. */
export function auditProblems(
  output: string,
  exitCode: number,
  packages: readonly { readonly name: string; readonly version: string }[],
): string[] {
  let result: unknown;
  try {
    result = JSON.parse(output);
  } catch {
    return ["npm audit signatures reported nothing readable"];
  }
  const problems: string[] = [];
  const invalid = field(result, "invalid");
  const missing = field(result, "missing");
  const verified = field(result, "verified");
  for (const [list, what] of [
    [invalid, "an invalid signature or attestation"],
    [missing, "a missing registry signature"],
  ] as const) {
    if (!Array.isArray(list)) problems.push("npm audit signatures reported no complete result");
    else {
      for (const entry of list) {
        problems.push(
          `${String(field(entry, "name"))}@${String(field(entry, "version"))} has ${what}`,
        );
      }
    }
  }
  for (const { name, version } of packages) {
    const entry = (Array.isArray(verified) ? verified : []).find(
      (candidate) => field(candidate, "name") === name && field(candidate, "version") === version,
    );
    if (field(entry, "attestations", "provenance", "predicateType") !== SLSA_PROVENANCE_V1) {
      problems.push(`npm audit signatures verified no provenance for ${name}@${version}`);
    }
  }
  if (exitCode !== 0 && problems.length === 0) problems.push("npm audit signatures did not pass");
  return problems;
}

/**
 * `npm audit signatures` over a scratch installation of exactly these versions, by the pinned npm,
 * with an empty configuration, no credential and no lifecycle script. Registry signatures are checked
 * for everything installed; every release package must also have a verified attestation.
 */
export async function auditSignatures(options: {
  readonly registry: string;
  readonly packages: readonly {
    readonly name: string;
    readonly version: string;
  }[];
  readonly run: NpmRunner;
  readonly path?: string;
}): Promise<void> {
  const home = await mkdtemp(path.join(tmpdir(), "ekklesia-provenance-audit-"));
  try {
    const project = path.join(home, "project");
    await mkdir(project);
    const userconfig = path.join(home, "npmrc");
    const globalconfig = path.join(home, "global-npmrc");
    await writeFile(
      userconfig,
      `registry=${options.registry}\n@ekklesia:registry=${options.registry}\n`,
      { mode: 0o600 },
    );
    await writeFile(globalconfig, "", { mode: 0o600 });
    await writeFile(
      path.join(project, "package.json"),
      serializeJson({
        dependencies: Object.fromEntries(
          options.packages.map((entry) => [entry.name, entry.version]),
        ),
        name: "ekklesia-provenance-audit",
        private: true,
        version: "0.0.0",
      }),
    );
    const env: Record<string, string> = {
      HOME: home,
      PATH: options.path ?? process.env.PATH ?? "",
      npm_config_audit: "false",
      npm_config_cache: path.join(home, "cache"),
      npm_config_fund: "false",
      npm_config_globalconfig: globalconfig,
      npm_config_ignore_scripts: "true",
      npm_config_update_notifier: "false",
      npm_config_userconfig: userconfig,
    };
    const install = await options.run(
      [
        "install",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--package-lock=false",
        "--omit=dev",
        "--omit=optional",
        "--omit=peer",
      ],
      { cwd: project, env },
    );
    if (install.exitCode !== 0) {
      throw new ProvenanceError(
        "REGISTRY_UNAVAILABLE",
        "The release's packages could not be installed for npm audit signatures.",
      );
    }
    const audit = await options.run(["audit", "signatures", "--json", "--include-attestations"], {
      cwd: project,
      env,
    });
    const problems = auditProblems(audit.stdout, audit.exitCode, options.packages);
    if (problems.length > 0) {
      throw new ProvenanceError("AUDIT_FAILED", "npm audit signatures did not pass.", problems);
    }
  } finally {
    await rm(home, { force: true, recursive: true });
  }
}

// ---------------------------------------------------------------------------------------------
// The release
// ---------------------------------------------------------------------------------------------

export interface ReleasePackage {
  readonly name: string;
  readonly version: string;
  readonly integrity: string;
}

/** What this tool reads from the sealed release manifest. */
export interface ReleaseFacts {
  readonly repository: string;
  readonly version: string;
  readonly commit: string;
  readonly base: string;
  readonly packages: readonly ReleasePackage[];
}

/** The release manifest's facts, after checking its bytes are the ones `prepare` sealed. */
export function releaseFacts(
  bytes: Uint8Array,
  sha256: string,
  identity: ReleaseIdentity,
): ReleaseFacts {
  if (!/^[0-9a-f]{64}$/u.test(sha256)) {
    throw new ProvenanceError(
      "INVALID_OPTIONS",
      "The release manifest's SHA-256 is not a hex digest.",
    );
  }
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) {
    throw new ProvenanceError(
      "INVALID_RELEASE",
      "The release manifest is not the one prepare sealed.",
    );
  }
  let manifest: unknown;
  try {
    manifest = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    throw new ProvenanceError("INVALID_RELEASE", "The release manifest is not JSON.");
  }
  const problems: string[] = [];
  const repository = field(manifest, "repository");
  const version = field(manifest, "version");
  const commit = field(manifest, "commit");
  const base = field(manifest, "base");
  if (repository !== identity.repository) problems.push(`it is for ${String(repository)}`);
  if (typeof version !== "string" || !RELEASE_VERSION.test(version)) {
    problems.push("its version is not MAJOR.MINOR.PATCH");
  }
  if (typeof commit !== "string" || !COMMIT.test(commit))
    problems.push("its release commit is malformed");
  if (typeof base !== "string" || !COMMIT.test(base)) problems.push("its base commit is malformed");
  const listed = field(manifest, "packages");
  const packages: ReleasePackage[] = [];
  const names = new Set<string>();
  for (const entry of Array.isArray(listed) ? listed : []) {
    const name = field(entry, "name");
    const entryVersion = field(entry, "version");
    const integrity = field(entry, "integrity");
    if (
      typeof name !== "string" ||
      !/^@ekklesia\/[a-z0-9-]+$/u.test(name) ||
      names.has(name) ||
      entryVersion !== version ||
      typeof integrity !== "string" ||
      integrityHex(integrity) === undefined
    ) {
      problems.push(`it lists a package wrongly: ${String(name)}`);
      continue;
    }
    names.add(name);
    packages.push({ integrity, name, version: version as string });
  }
  const expectedNames = PUBLIC_PACKAGES.map((entry) => entry.name).sort();
  if (JSON.stringify([...names].sort()) !== JSON.stringify(expectedNames)) {
    problems.push(`it does not list exactly the ${expectedNames.length} public packages`);
  }
  if (problems.length > 0) {
    throw new ProvenanceError("INVALID_RELEASE", "The release manifest is refused.", problems);
  }
  return {
    base: base as string,
    commit: commit as string,
    packages,
    repository: repository as string,
    version: version as string,
  };
}

/** The run that staged each package, from the staging evidence, which must be this release's. */
export function stagingRuns(
  evidence: unknown,
  release: ReleaseFacts,
  registry: string,
): Map<string, StagingRun> {
  const problems: string[] = [];
  if (!isRecord(evidence) || evidence.stagingEvidence !== STAGING_EVIDENCE_FORMAT) {
    throw new ProvenanceError("INVALID_EVIDENCE", "The staging evidence is not staging evidence.");
  }
  if (
    field(evidence, "packageTrain", "version") !== release.version ||
    field(evidence, "packageTrain", "revision") !== release.commit
  ) {
    problems.push("it belongs to another release");
  }
  if (evidence.registry !== registry) problems.push("it names another registry");
  const runs = new Map<string, StagingRun>();
  const entries = Array.isArray(evidence.packages) ? evidence.packages : [];
  for (const expected of release.packages) {
    const entry = entries.filter((candidate) => field(candidate, "name") === expected.name);
    if (entry.length !== 1) {
      problems.push(`it records ${expected.name} ${entry.length} times, not once`);
      continue;
    }
    const recorded = entry[0];
    if (
      field(recorded, "version") !== expected.version ||
      field(recorded, "integrity") !== expected.integrity
    ) {
      problems.push(`it records ${expected.name} with other bytes or another version`);
      continue;
    }
    const id = field(recorded, "run", "id");
    const attempt = field(recorded, "run", "attempt");
    if (
      typeof field(recorded, "stageId") !== "string" ||
      typeof id !== "string" ||
      typeof attempt !== "string" ||
      !RUN_NUMBER.test(id) ||
      !RUN_NUMBER.test(attempt)
    ) {
      problems.push(`it does not record which run staged ${expected.name}`);
      continue;
    }
    runs.set(expected.name, { attempt, id });
  }
  if (entries.length !== release.packages.length) {
    problems.push("it records other packages than the release manifest lists");
  }
  if (problems.length > 0) {
    throw new ProvenanceError("INVALID_EVIDENCE", "The staging evidence is refused.", problems);
  }
  return runs;
}

export interface ProvenanceRecord {
  readonly provenanceRecord: typeof PROVENANCE_RECORD_FORMAT;
  readonly release: {
    readonly version: string;
    readonly commit: string;
    readonly base: string;
    readonly releaseManifestSha256: string;
  };
  readonly registry: string;
  readonly signer: { readonly identity: string; readonly issuer: string };
  readonly verifiedAt: string;
  readonly packages: readonly {
    readonly name: string;
    readonly version: string;
    readonly integrity: string;
    readonly run: StagingRun;
    readonly provenance: VerifiedProvenance;
  }[];
  readonly auditSignatures: "passed";
}

export interface VerifyProvenanceOptions {
  readonly releaseManifest: Uint8Array;
  readonly releaseManifestSha256: string;
  readonly evidence: unknown;
  readonly registry: string;
  readonly verifier: BundleVerifier;
  readonly runNpm: NpmRunner;
  readonly identity?: ReleaseIdentity;
  readonly fetch?: typeof fetch;
  readonly now?: () => Date;
  readonly log?: (line: string) => void;
}

async function anonymousJson(
  fetchImplementation: typeof fetch,
  url: string,
  what: string,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImplementation(url, {
      headers: { accept: "application/json" },
      redirect: "error",
    });
  } catch {
    throw new ProvenanceError("REGISTRY_UNAVAILABLE", "The registry could not be reached.");
  }
  if (response.status === 404) return undefined;
  if (!response.ok) {
    throw new ProvenanceError(
      "REGISTRY_UNAVAILABLE",
      `The registry answered ${response.status} for ${what}.`,
    );
  }
  try {
    return await response.json();
  } catch {
    throw new ProvenanceError(
      "REGISTRY_UNAVAILABLE",
      `The registry's answer for ${what} is not JSON.`,
    );
  }
}

/** Verifies every package's provenance, then `npm audit signatures`, and returns the record. */
export async function verifyProvenance(
  options: VerifyProvenanceOptions,
): Promise<ProvenanceRecord> {
  const identity = options.identity ?? EKKLESIA_RELEASE_IDENTITY;
  const log = options.log ?? (() => {});
  const fetchImplementation = options.fetch ?? fetch;
  let registry: string;
  try {
    registry = normalizeRegistry(options.registry);
  } catch (error) {
    throw new ProvenanceError(
      "INVALID_OPTIONS",
      error instanceof Error ? error.message : "The registry is refused.",
    );
  }
  const release = releaseFacts(options.releaseManifest, options.releaseManifestSha256, identity);
  const runs = stagingRuns(options.evidence, release, registry);
  const reader = registryReader(registry, undefined, fetchImplementation);
  const packages: ProvenanceRecord["packages"][number][] = [];
  for (const entry of release.packages) {
    let packument: Record<string, unknown> | undefined;
    try {
      packument = await reader.packument(entry.name);
    } catch (error) {
      if (error instanceof PublicationError) {
        throw new ProvenanceError("REGISTRY_UNAVAILABLE", error.message);
      }
      throw error;
    }
    const versions = field(packument, "versions");
    const published = field(versions, entry.version);
    const attestations = await anonymousJson(
      fetchImplementation,
      attestationsUrl(registry, entry.name, entry.version),
      `the attestations of ${entry.name}@${entry.version}`,
    );
    const run = runs.get(entry.name) as StagingRun;
    const provenance = checkProvenance({
      attestations,
      build: { commit: release.base, identity, run },
      registry,
      subject: entry,
      verifier: options.verifier,
      version: isRecord(published) ? published : undefined,
    });
    log(
      `${entry.name}@${entry.version}: provenance verified (run ${run.id}, attempt ${run.attempt}, log index ${provenance.transparencyLogIndex})`,
    );
    packages.push({
      integrity: entry.integrity,
      name: entry.name,
      provenance,
      run,
      version: entry.version,
    });
  }
  await auditSignatures({
    packages: release.packages,
    registry,
    run: options.runNpm,
  });
  log(`npm audit signatures passed for ${release.packages.length} packages`);
  return {
    auditSignatures: "passed",
    packages,
    provenanceRecord: PROVENANCE_RECORD_FORMAT,
    registry,
    release: {
      base: release.base,
      commit: release.commit,
      releaseManifestSha256: options.releaseManifestSha256,
      version: release.version,
    },
    signer: {
      identity: signerIdentity(identity),
      issuer: GITHUB_ACTIONS_ISSUER,
    },
    verifiedAt: (options.now ?? (() => new Date()))().toISOString(),
  };
}

// ---------------------------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------------------------

const VALUE_OPTIONS = Object.freeze({
  "--evidence": "evidence",
  "--npm-cli": "npmCli",
  "--out": "out",
  "--registry": "registry",
  "--release-manifest": "releaseManifest",
  "--release-manifest-sha256": "releaseManifestSha256",
} as const);

type Parsed = Record<(typeof VALUE_OPTIONS)[keyof typeof VALUE_OPTIONS], string>;

const USAGE = `Usage: node scripts/verify-provenance.ts --release-manifest <${RELEASE_MANIFEST_FILE}> --release-manifest-sha256 <hex> --evidence <staging evidence> --registry <url> --npm-cli <pinned npm's bin/npm-cli.js> --out <provenance record>`;

/** Every option is required, given once, and nothing else is accepted. */
export function parseProvenanceArguments(argv: readonly string[]): Parsed {
  const values: Partial<Parsed> = {};
  for (let index = 0; index < argv.length; index += 2) {
    const argument = argv[index] ?? "";
    const key = Object.hasOwn(VALUE_OPTIONS, argument)
      ? VALUE_OPTIONS[argument as keyof typeof VALUE_OPTIONS]
      : undefined;
    const value = argv[index + 1];
    if (key === undefined || value === undefined || value.startsWith("--") || key in values) {
      throw new ProvenanceError("INVALID_OPTIONS", USAGE);
    }
    values[key] = value;
  }
  for (const key of Object.values(VALUE_OPTIONS)) {
    if (values[key] === undefined || values[key] === "")
      throw new ProvenanceError("INVALID_OPTIONS", USAGE);
  }
  return values as Parsed;
}

/** Exit codes: 0 verified, 3 provenance or signatures refused, 64 usage, 1 anything else. */
async function main(argv: readonly string[]): Promise<number> {
  const print = (line: string) => process.stdout.write(`${line}\n`);
  let cache: string | undefined;
  try {
    const values = parseProvenanceArguments(argv);
    const readInput = async (file: string, what: string) => {
      try {
        return await readFile(file);
      } catch {
        throw new ProvenanceError("INVALID_OPTIONS", `The ${what} could not be read.`);
      }
    };
    const releaseManifest = await readInput(values.releaseManifest, "release manifest");
    let evidence: unknown;
    try {
      evidence = JSON.parse(
        (await readInput(values.evidence, "staging evidence")).toString("utf8"),
      );
    } catch (error) {
      if (error instanceof ProvenanceError) throw error;
      throw new ProvenanceError("INVALID_EVIDENCE", "The staging evidence is not JSON.");
    }
    // A fresh cache: the trust root is the one embedded in the pinned npm, renewed online.
    cache = await mkdtemp(path.join(tmpdir(), "ekklesia-sigstore-tuf-"));
    const verifier = await pinnedSigstore(values.npmCli, {
      cachePath: cache,
      kind: "tuf",
    });
    const record = await verifyProvenance({
      evidence,
      log: print,
      registry: values.registry,
      releaseManifest,
      releaseManifestSha256: values.releaseManifestSha256,
      runNpm: pinnedNpmRunner(path.resolve(values.npmCli)),
      verifier,
    });
    await writeFile(values.out, serializeJson(record));
    print(
      `Provenance verified for release ${record.release.version}: ${record.packages.length} packages, from ${record.signer.identity}.`,
    );
    return 0;
  } catch (error) {
    if (error instanceof ProvenanceError) {
      process.stderr.write(`${error.message}\n`);
      for (const problem of error.problems) process.stderr.write(`  ${problem}\n`);
      if (error.code === "INVALID_OPTIONS") return 64;
      return error.code === "PROVENANCE_FAILED" || error.code === "AUDIT_FAILED" ? 3 : 1;
    }
    process.stderr.write("Provenance verification failed unexpectedly.\n");
    return 1;
  } finally {
    if (cache !== undefined) await rm(cache, { force: true, recursive: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
