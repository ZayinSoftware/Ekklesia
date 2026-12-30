// Types for release-authorization.mjs, which runs in a plain Node container and so stays JavaScript.

export declare const AUTHORIZATION_PREDICATE_TYPE: "https://github.com/ZayinSoftware/Ekklesia/release-authorization/v1";
export declare const AUTHORIZATION_FORMAT: 1;
export declare const IN_TOTO_STATEMENT_V1: "https://in-toto.io/Statement/v1";
export declare const GITHUB_ACTIONS_ISSUER: "https://token.actions.githubusercontent.com";
export declare const RELEASE_WORKFLOW: ".github/workflows/release.yml";
export declare const RELEASE_REF: "refs/heads/main";
export declare const RELEASE_TRIGGER: "workflow_dispatch";
export declare const GITHUB_HOSTED: "github-hosted";
export declare const PUBLIC_GOOD_ORGANIZATION: "sigstore.dev";
export declare const SIGSTORE_TUF_HOST: "tuf-repo-cdn.sigstore.dev";
export declare const RELEASE_MANIFEST_FORMAT: 1;
export declare const RELEASE_MANIFEST_NAME: "ekklesia-release-manifest.json";
export declare const AUTHORIZATION_BUNDLE_NAME: "ekklesia-release-authorization.sigstore.json";
export declare const LIMITS: Readonly<{
  manifestBytes: number;
  bundleBytes: number;
  assetBytes: number;
  verifierOutputBytes: number;
  verifierArchiveBytes: number;
  verifierMs: number;
}>;

export interface Signer {
  readonly repositoryId: string;
  readonly ownerId: string;
  /** Exactly the npm packages its releases publish. */
  readonly packages: readonly string[];
  /** The `verify` results its authorization must record, each a pass. */
  readonly checks: readonly string[];
}
export declare const SIGNERS: Readonly<{
  "ZayinSoftware/Ekklesia": Signer;
  "ZayinSoftware/Signage": Signer;
  "ZayinSoftware/Announcements": Signer;
  "ZayinSoftware/Calendar": Signer;
}>;

export interface VerifierArchive {
  readonly file: string;
  readonly sha256: string;
}
export declare const VERIFIER: Readonly<{
  repository: string;
  version: string;
  archives: Readonly<Record<"linux-amd64" | "linux-arm64", VerifierArchive>>;
}>;

export declare class AuthorizationError extends Error {
  readonly code: string;
  readonly problems: readonly string[];
  constructor(code: string, problems?: readonly string[]);
}

export interface NamedDigest {
  readonly name: string;
  readonly sha256: string;
}
export declare const UPDATE_IMAGES: readonly ["object-storage", "postgres"];
/** What a release states about being updated to (ADR 0152 §14). */
export interface UpdateFacts {
  readonly attended: readonly string[];
  readonly from: readonly string[];
  readonly previousImagesOpen: readonly string[];
}
export interface ReleaseManifestFacts {
  readonly assets: readonly NamedDigest[];
  readonly base: string;
  readonly commit: string;
  readonly packages: readonly { name: string; version: string; integrity: string }[];
  readonly prerelease: boolean;
  readonly repository: string;
  readonly tag: string;
  /** Only when it states them as this verifier knows them: without, the terminal's attended upgrade. */
  readonly update?: UpdateFacts;
  readonly version: string;
}
export interface Run {
  readonly id: string;
  readonly attempt: string;
}
export interface Expected {
  readonly assets: readonly NamedDigest[];
  readonly manifest: ReleaseManifestFacts;
  readonly manifestName: string;
  readonly manifestSha256: string;
  readonly repository: string;
}
export interface PackageEvidence {
  readonly name: string;
  readonly version: string;
  readonly integrity: string;
  readonly provenance: { readonly bundleSha256: string; readonly transparencyLogIndex: string };
}

export declare function sha256(bytes: Uint8Array | string): string;
export declare function verifierArchive(
  platform?: string,
  arch?: string,
): VerifierArchive | undefined;
export declare function signerOf(
  repository: string,
  signers?: Readonly<Record<string, Partial<Signer>>>,
): Signer;
export declare function releasePrecedes(earlier: string, later: string): boolean;
export declare function parseUpdateFacts(value: unknown, version: string): UpdateFacts | undefined;
export declare function parseReleaseManifest(bytes: Uint8Array): ReleaseManifestFacts;
export declare function authorizationStatement(
  options: Readonly<{
    manifestName: string;
    manifestBytes: Uint8Array;
    assets: readonly NamedDigest[];
    packages: readonly PackageEvidence[];
    verification: readonly { check: string; result: string }[];
    run: Run;
  }>,
): Record<string, unknown> & { predicate: Record<string, unknown> };
export declare function statementProblems(statement: unknown, expected: Expected): string[];
export declare function expectedCertificate(
  repository: string,
  base: string,
): Readonly<Record<string, string>>;
export declare function verifiedProblems(
  results: unknown,
  expected: Expected,
): { problems: string[]; run?: Run };
export declare function verifierArguments(
  options: Readonly<{ manifestPath: string; bundlePath: string; repository: string; base: string }>,
): string[];
export declare function verifierEnvironment(
  home: string,
  trustState: string,
): Record<string, string>;
export declare function unpackVerifier(
  archivePath: string,
  directory: string,
  archive?: VerifierArchive,
): Promise<string>;
export interface VerifiedRelease {
  /** Each file the caller uses, by name, with the SHA-256 it was verified at. */
  readonly assets: readonly NamedDigest[];
  readonly base: string;
  readonly commit: string;
  readonly manifestSha256: string;
  readonly prerelease: boolean;
  readonly repository: string;
  readonly run: Run;
  readonly tag: string;
  readonly update?: UpdateFacts;
  readonly version: string;
}
export declare function verifyReleaseAuthorization(
  options: Readonly<{
    verifierArchive: string;
    trustState: string;
    repository: string;
    version: string;
    manifestPath: string;
    bundlePath: string;
    assets?: readonly string[];
  }>,
): Promise<VerifiedRelease>;
export declare function acquireVerifier(
  out: string,
  options?: Readonly<{ ca?: string | Buffer }>,
): Promise<VerifierArchive>;
export declare function ensureVerifier(
  directory: string,
  options?: Readonly<{ ca?: string | Buffer }>,
): Promise<VerifierArchive>;
export declare function parseVerifyArguments(argv: readonly string[]): {
  assets: string[];
  verifierArchive: string;
  trustState: string;
  repository: string;
  version: string;
  manifestPath: string;
  bundlePath: string;
};
export interface FetchedRelease extends VerifiedRelease {
  readonly assets: readonly NamedDigest[];
}
export declare function fetchRelease(
  options: Readonly<{
    verifierArchive: string;
    trustState: string;
    repository: string;
    version: string;
    out: string;
    ca?: string | Buffer;
    assets?: readonly string[];
    deadlineMs?: number;
  }>,
): Promise<FetchedRelease>;
export declare function parseReleaseArguments(argv: readonly string[]): {
  assets: string[];
  verifierArchive: string;
  trustState: string;
  repository: string;
  version: string;
  out: string;
  ca?: string;
};
export declare function parseCommandLine(
  argv: readonly string[],
):
  | { command: "acquire"; archive: string }
  | { command: "ensure"; directory: string; ca: string | undefined }
  | { command: "verify"; options: ReturnType<typeof parseVerifyArguments> }
  | { command: "release"; options: ReturnType<typeof parseReleaseArguments> };
