import { createHash } from "node:crypto";
import {
  AUTHORIZATION_PREDICATE_TYPE,
  authorizationStatement,
  expectedCertificate,
  type NamedDigest,
  SIGNERS,
} from "../deploy/scripts/release-authorization.mjs";
import type { WorkflowRun } from "./test-sigstore.ts";

/**
 * One release of Ekklesia, as the release workflow would seal and authorize it: its manifest, its
 * other assets, and the statement `authorize` signs. Shared by the verifier's unit and integration
 * tests.
 */

export const REPOSITORY = "ZayinSoftware/Ekklesia";
export const VERSION = "0.2.11";
export const BASE = "5d41402abc4b2a76b9719d911017c592ae0f1c2e";
export const COMMIT = "7c4a8d09ca3762af61e59520943dc26494f8941b";
export const MANIFEST_NAME = "ekklesia-release-manifest.json";
export const RUN = Object.freeze({ attempt: "1", id: "26312671957" });
/** A release of Signage, a first-party module: it publishes no npm package. */
export const MODULE_REPOSITORY = "ZayinSoftware/Signage";
export const MODULE_VERSION = "0.4.0";

const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const integrity = (bytes: Buffer) =>
  `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

export interface ReleaseFile {
  readonly name: string;
  readonly bytes: Buffer;
}

export interface Release {
  readonly manifest: Record<string, unknown>;
  readonly manifestBytes: Buffer;
  /** The sealed train files the manifest lists. */
  readonly sealed: readonly ReleaseFile[];
  /** Evidence files the authorization also covers. */
  readonly evidence: readonly ReleaseFile[];
}

/** Ekklesia's release: its whole public train, as the release workflow seals it. */
export function release(
  manifestChanges: (manifest: Record<string, unknown>) => void = () => {},
): Release {
  const tarballs = SIGNERS[REPOSITORY].packages.map((name) => ({
    bytes: Buffer.from(`${name} ${VERSION} tarball`),
    name: `${name.slice(1).replace("/", "-")}-${VERSION}.tgz`,
    package: name,
  }));
  const sealed: ReleaseFile[] = [
    ...tarballs.map(({ bytes, name }) => ({ bytes, name })),
    { bytes: Buffer.from("package train manifest\n"), name: "ekklesia-package-train.json" },
    { bytes: Buffer.from("sums\n"), name: "SHA256SUMS" },
  ];
  const manifest: Record<string, unknown> = {
    assets: sealed.map((file) => ({
      name: file.name,
      sha256: sha256(file.bytes),
      size: file.bytes.length,
    })),
    base: BASE,
    branch: `release/v${VERSION}`,
    commit: COMMIT,
    images: [],
    main: {
      ci: { checkedCommit: BASE, checks: [], commit: BASE, kind: "push" },
      rules: [{ type: "pull_request" }, { type: "required_status_checks" }],
    },
    packages: tarballs.map((tarball) => ({
      integrity: integrity(tarball.bytes),
      name: tarball.package,
      version: VERSION,
    })),
    prerelease: false,
    releaseManifest: 1,
    repository: REPOSITORY,
    tag: `v${VERSION}`,
    update: {
      attended: ["A sentence."],
      from: ["0.2.9", "0.2.10"],
      previousImagesOpen: ["postgres"],
    },
    version: VERSION,
    workflowRun: RUN.id,
  };
  manifestChanges(manifest);
  return {
    evidence: [
      { bytes: Buffer.from("staging evidence\n"), name: "staging-evidence.json" },
      { bytes: Buffer.from("provenance record\n"), name: "provenance-record.json" },
    ],
    manifest,
    manifestBytes: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`),
    sealed,
  };
}

/** A release of Signage: its Module Package pair, and no npm package. */
export function moduleRelease(
  manifestChanges: (manifest: Record<string, unknown>) => void = () => {},
): Release {
  const file = `signage-${MODULE_VERSION}-linux-x64-glibc.tar.gz`;
  const bytes = Buffer.from(`signage ${MODULE_VERSION} module package`);
  const sealed: ReleaseFile[] = [
    { bytes, name: file },
    { bytes: Buffer.from(`${sha256(bytes)}  ${file}\n`), name: `${file}.sha256` },
  ];
  const manifest: Record<string, unknown> = {
    assets: sealed.map((entry) => ({
      name: entry.name,
      sha256: sha256(entry.bytes),
      size: entry.bytes.length,
    })),
    base: BASE,
    branch: `release/v${MODULE_VERSION}`,
    commit: COMMIT,
    main: {
      ci: { checkedCommit: BASE, checks: [], commit: BASE, kind: "push" },
      rules: [{ type: "pull_request" }, { type: "required_status_checks" }],
    },
    packages: [],
    prerelease: false,
    releaseManifest: 1,
    repository: MODULE_REPOSITORY,
    tag: `v${MODULE_VERSION}`,
    version: MODULE_VERSION,
    workflowRun: RUN.id,
  };
  manifestChanges(manifest);
  return {
    evidence: [],
    manifest,
    manifestBytes: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`),
    sealed,
  };
}

export const digests = (files: readonly ReleaseFile[]): NamedDigest[] =>
  files.map((file) => ({ name: file.name, sha256: sha256(file.bytes) }));

export const VERIFICATION = [
  { check: "published-bytes", result: "pass" },
  { check: "npm-provenance", result: "pass" },
  { check: "npm-audit-signatures", result: "pass" },
];

/** Every check Signage's release workflow proves, each a pass. */
export const MODULE_VERIFICATION = SIGNERS[MODULE_REPOSITORY].checks.map((check) => ({
  check,
  result: "pass",
}));

/** The authorization `authorize` signs for `subject`. */
export function statement(subject: Release = release()): Record<string, unknown> & {
  predicate: Record<string, unknown>;
} {
  const manifest = subject.manifest as {
    packages: { name: string; integrity: string }[];
    repository: string;
  };
  return authorizationStatement({
    assets: digests([...subject.sealed, ...subject.evidence]),
    manifestBytes: subject.manifestBytes,
    manifestName: MANIFEST_NAME,
    packages: manifest.packages.map((entry, index) => ({
      ...entry,
      provenance: {
        bundleSha256: sha256(`bundle ${index}`),
        transparencyLogIndex: `${700 + index}`,
      },
      version: VERSION,
    })),
    run: RUN,
    verification: manifest.repository === MODULE_REPOSITORY ? MODULE_VERIFICATION : VERIFICATION,
  });
}

/**
 * `signed`, re-pointed at `subject`'s manifest: what a release workflow that sealed `subject` would
 * sign, for a manifest `authorize` itself would refuse to build a statement for.
 */
export function resealed(
  signed: ReturnType<typeof statement>,
  subject: Release,
): ReturnType<typeof statement> {
  const digest = sha256(subject.manifestBytes);
  const copy = structuredClone(signed);
  const [manifest] = copy.subject as { digest: { sha256: string } }[];
  if (manifest === undefined) throw new Error("the statement has no subject");
  manifest.digest.sha256 = digest;
  (copy.predicate.manifest as { sha256: string }).sha256 = digest;
  return copy;
}

/** The release workflow's run that authorized it, as Fulcio would certify it. */
export const AUTHORIZING_RUN: WorkflowRun = Object.freeze({
  commit: BASE,
  ownerId: "364608089",
  ref: "refs/heads/main",
  repository: REPOSITORY,
  repositoryId: "1482789428",
  runAttempt: RUN.attempt,
  runId: RUN.id,
  runner: "github-hosted",
  trigger: "workflow_dispatch",
  workflow: ".github/workflows/release.yml",
});

/** What `gh attestation verify --format json` reports for a verified bundle of `signed`. */
export function verifiedOutput(
  signed: Record<string, unknown>,
  certificate: Record<string, string | undefined> = {},
): unknown[] {
  return [
    {
      attestation: { bundle: {} },
      verificationResult: {
        mediaType: "application/vnd.dev.sigstore.verificationresult+json;version=0.1",
        signature: {
          certificate: {
            certificateIssuer: "CN=sigstore-intermediate,O=sigstore.dev",
            ...expectedCertificate(REPOSITORY, BASE),
            runInvocationURI: `https://github.com/${REPOSITORY}/actions/runs/${RUN.id}/attempts/${RUN.attempt}`,
            sourceRepositoryVisibilityAtSigning: "public",
            ...certificate,
          },
        },
        statement: signed,
        verifiedTimestamps: [
          { timestamp: "2026-12-06T00:00:00Z", type: "Tlog", uri: "https://rekor.sigstore.dev" },
        ],
      },
    },
  ];
}

/** Signage's release workflow's run, as Fulcio would certify it. */
export const AUTHORIZING_MODULE_RUN: WorkflowRun = Object.freeze({
  ...AUTHORIZING_RUN,
  repository: MODULE_REPOSITORY,
  repositoryId: "1482795056",
});

export { AUTHORIZATION_PREDICATE_TYPE };
