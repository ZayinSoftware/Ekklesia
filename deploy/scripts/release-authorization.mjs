// The release authorization and its pinned verifier (ADR 0108 §18, §19 requirement 4; issue #7).
//
// A release is authentic only when its release workflow's `authorize` job signed a release
// authorization for it: an in-toto statement of the type below, signed through Sigstore's public-good
// instance with the job's GitHub Actions identity, whose subjects are the release manifest and every
// other release asset. docs/development/releases.md ("The release authorization") defines it. This
// file is the one definition of what it says and of what a verifier requires of it; the installer,
// the module-ranges gate and the release workflow all use it.
//
//   node release-authorization.mjs acquire <archive>
//   node release-authorization.mjs ensure <directory> [<CA file>]
//   node release-authorization.mjs verify --verifier <archive> --trust-state <directory>
//     --repository <owner>/<repository> --version <version> --manifest <file> --bundle <file>
//     [--asset <file>]...
//   node release-authorization.mjs release --verifier <archive> --trust-state <directory>
//     --repository <owner>/<repository> --version <version> --out <directory> [--ca <CA file>]
//     [--asset <name>]...
//
// `acquire` downloads the pinned GitHub CLI's release archive for this machine to <archive>, kept only
// if its SHA-256 is the pinned one; the release workflow runs it. `ensure` keeps that archive in
// <directory> for an installer: the one there when its SHA-256 is the pinned one, or else one it
// downloads, kept only if it is. `release` reads the published release from GitHub's fixed origins
// (github-release.mjs), downloads its manifest, its bundle and each named asset into <out>, and then
// verifies them as `verify` does. `verify` checks the archive against its pin again, unpacks it into
// a private directory, and runs `gh attestation verify` with `--bundle`, so no GitHub sign-in is used:
//
//   - gh verifies the bundle against Sigstore's public-good trust root: the certificate chain, its
//     certificate timestamp, the transparency log entry and its time, and the statement's signature;
//   - gh requires the issuer, the exact workflow and ref, a GitHub-hosted runner, the base commit,
//     the predicate type, and the manifest's SHA-256 among the statement's subjects;
//   - this file then requires the rest from the certificate gh verified (the repository's and owner's
//     numeric IDs, the trigger, the run), and only then reads the predicate, as a statement by that
//     identity: it must agree with the release manifest and with every asset the caller uses.
//
// The trust root is the one embedded in the pinned gh, renewed through TUF from
// tuf-repo-cdn.sigstore.dev into <trust-state>, which the caller keeps, so the next run renews from
// the last trusted root. gh reaches nothing else: every other host it would contact goes to a proxy
// that does not exist. No option supplies another trust root, skips a check or names another
// identity. A refusal prints `release-authorization: <CODE>` and the reasons, and exits 1.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { rootCertificates } from "node:tls";

import {
  downloadReleaseAsset,
  GitHubReleaseError,
  readRelease,
  saveReleaseAsset,
} from "./github-release.mjs";

export const AUTHORIZATION_PREDICATE_TYPE =
  "https://github.com/ZayinSoftware/Ekklesia/release-authorization/v1";
export const AUTHORIZATION_FORMAT = 1;
export const IN_TOTO_STATEMENT_V1 = "https://in-toto.io/Statement/v1";
export const GITHUB_ACTIONS_ISSUER = "https://token.actions.githubusercontent.com";
export const RELEASE_WORKFLOW = ".github/workflows/release.yml";
export const RELEASE_REF = "refs/heads/main";
export const RELEASE_TRIGGER = "workflow_dispatch";
export const GITHUB_HOSTED = "github-hosted";
/** The organisation of Sigstore's public-good certificate authority. */
export const PUBLIC_GOOD_ORGANIZATION = "sigstore.dev";
/** The one host the verifier may reach: Sigstore's TUF repository (ADR 0108 §11). */
export const SIGSTORE_TUF_HOST = "tuf-repo-cdn.sigstore.dev";
export const RELEASE_MANIFEST_FORMAT = 1;
/**
 * The release assets every authorized release carries, Core's and each first-party module's alike:
 * its release manifest, and the Sigstore bundle of its release authorization.
 */
export const RELEASE_MANIFEST_NAME = "ekklesia-release-manifest.json";
export const AUTHORIZATION_BUNDLE_NAME = "ekklesia-release-authorization.sigstore.json";
export const LIMITS = Object.freeze({
  manifestBytes: 1024 * 1024,
  bundleBytes: 1024 * 1024,
  /** Any other asset a caller uses: a Module Package's compressed limit, the largest of them. */
  assetBytes: 256 * 1024 * 1024,
  verifierOutputBytes: 4 * 1024 * 1024,
  verifierArchiveBytes: 64 * 1024 * 1024,
  verifierMs: 120_000,
});

/** What a first-party module's release workflow proves before it authorizes a release: the same for
 * every module, first Signage's (its ADR 0016). */
const MODULE_CHECKS = Object.freeze([
  "release-commit",
  "module-package",
  "integration",
  "corresponding-source",
  "published-bytes",
]);

/** A first-party module's signer: its repository's numeric ID, in the same organization as Ekklesia. */
const moduleSigner = (repositoryId) =>
  Object.freeze({
    repositoryId,
    ownerId: "364608089",
    packages: Object.freeze([]),
    checks: MODULE_CHECKS,
  });

/**
 * The repositories whose release workflow may authorize a release, pinned by their numeric IDs, so a
 * renamed, transferred or re-created repository fails. Ekklesia, and every first-party module in
 * `.github/first-party-modules.txt`. Changing this is a reviewed change to main.
 *
 * - `packages`: exactly the npm packages a release publishes, each once: Ekklesia's whole public train
 *   (ADR 0053, `PUBLIC_PACKAGES` in scripts/package-release.ts), and none for a module;
 * - `checks`: the `verify` results the authorization must record, each a pass. A signer whose checks
 *   are not defined authorizes nothing.
 */
export const SIGNERS = Object.freeze({
  "ZayinSoftware/Ekklesia": Object.freeze({
    repositoryId: "1482789428",
    ownerId: "364608089",
    packages: Object.freeze([
      "@ekklesia/module-sdk",
      "@ekklesia/module-database",
      "@ekklesia/module-ui-sdk",
      "@ekklesia/design-tokens",
      "@ekklesia/module-ui-build",
      "@ekklesia/module-pack",
      "@ekklesia/typescript-config",
      "@ekklesia/ui",
      "@ekklesia/contracts",
    ]),
    checks: Object.freeze(["published-bytes", "npm-provenance", "npm-audit-signatures"]),
  }),
  "ZayinSoftware/Signage": moduleSigner("1482795056"),
  "ZayinSoftware/Announcements": moduleSigner("1513058459"),
  "ZayinSoftware/Calendar": moduleSigner("1513058733"),
});

/**
 * The pinned verifier: one exact GitHub CLI release, each archive by SHA-256 (from that release's
 * checksums file, and checked against the archive). A new version is a reviewed change to main, and
 * the installation guide pins the same archives.
 */
export const VERIFIER = Object.freeze({
  repository: "cli/cli",
  version: "2.105.0",
  archives: Object.freeze({
    "linux-amd64": Object.freeze({
      file: "gh_2.105.0_linux_amd64.tar.gz",
      sha256: "79e7ab5db738c48777b696e374f8b428f0647debfb424f44d2f426370407fe2f",
    }),
    "linux-arm64": Object.freeze({
      file: "gh_2.105.0_linux_arm64.tar.gz",
      sha256: "b1278c75107423d818f1937fd92cafc9e5e9b606631568f68d7fb816f5885a02",
    }),
  }),
});

export class AuthorizationError extends Error {
  constructor(code, problems = []) {
    super(code);
    this.code = code;
    this.problems = Object.freeze([...problems]);
  }
}

const HEX40 = /^[0-9a-f]{40}$/u;
const HEX64 = /^[0-9a-f]{64}$/u;
const RUN_NUMBER = /^[1-9][0-9]{0,19}$/u;
const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$/u;
const ASSET_NAME = /^[A-Za-z0-9._+-]{1,200}$/u;
const CHECK = /^[a-z0-9]+(-[a-z0-9]+)*$/u;
const INTEGRITY = /^sha512-[A-Za-z0-9+/]{86}==$/u;
const PACKAGE_NAME = /^@[a-z0-9][a-z0-9._-]{0,213}\/[a-z0-9][a-z0-9._-]{0,213}$/u;

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/** This machine's pinned archive, or none. */
export function verifierArchive(platform = process.platform, arch = process.arch) {
  const key = platform === "linux" ? { arm64: "linux-arm64", x64: "linux-amd64" }[arch] : undefined;
  return key === undefined ? undefined : VERIFIER.archives[key];
}

/**
 * The pinned signer of `repository`. Refuses one that is not pinned, and one whose publication or
 * `verify` results are not defined: it authorizes nothing until they are.
 */
export function signerOf(repository, signers = SIGNERS) {
  const signer = Object.hasOwn(signers, repository) ? signers[repository] : undefined;
  if (
    signer === undefined ||
    !Array.isArray(signer.packages) ||
    !Array.isArray(signer.checks) ||
    signer.checks.length === 0
  ) {
    throw new AuthorizationError("REPOSITORY_NOT_TRUSTED");
  }
  return signer;
}

// --- The release manifest ---------------------------------------------------------------------

/**
 * The fields of a release manifest (docs/development/releases.md, "The release manifest of a
 * release") that the authorization is checked against. A first-party module's release manifest
 * carries the same fields. A manifest without main's protection record is refused (ADR 0108 §18).
 */
export function parseReleaseManifest(bytes) {
  let manifest;
  try {
    manifest = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch {
    throw new AuthorizationError("MANIFEST_MALFORMED", ["the release manifest is not JSON"]);
  }
  const problems = [];
  if (!isRecord(manifest) || manifest.releaseManifest !== RELEASE_MANIFEST_FORMAT) {
    throw new AuthorizationError("MANIFEST_MALFORMED", [
      "the file is not a release manifest of a format this verifier knows",
    ]);
  }
  if (typeof manifest.repository !== "string") problems.push("it names no repository");
  if (typeof manifest.version !== "string" || !VERSION.test(manifest.version)) {
    problems.push("it names no exact version");
  }
  if (manifest.tag !== `v${manifest.version}`) problems.push("its tag is not v<version>");
  for (const field of ["commit", "base"]) {
    if (typeof manifest[field] !== "string" || !HEX40.test(manifest[field])) {
      problems.push(`its ${field} commit is not a full commit ID`);
    }
  }
  if (typeof manifest.prerelease !== "boolean") problems.push("it does not classify the release");
  const assets = Array.isArray(manifest.assets) ? manifest.assets : undefined;
  if (
    assets === undefined ||
    !assets.every(
      (asset) =>
        isRecord(asset) &&
        typeof asset.name === "string" &&
        ASSET_NAME.test(asset.name) &&
        typeof asset.sha256 === "string" &&
        HEX64.test(asset.sha256),
    ) ||
    new Set(assets.map((asset) => asset.name)).size !== assets.length
  ) {
    problems.push("its assets are not each named once with a SHA-256");
  }
  const packages = Array.isArray(manifest.packages) ? manifest.packages : undefined;
  if (
    packages === undefined ||
    !packages.every(
      (entry) =>
        isRecord(entry) &&
        typeof entry.name === "string" &&
        PACKAGE_NAME.test(entry.name) &&
        entry.version === manifest.version &&
        typeof entry.integrity === "string" &&
        INTEGRITY.test(entry.integrity),
    ) ||
    new Set(packages.map((entry) => entry.name)).size !== packages.length
  ) {
    problems.push("its packages are not each named once with this version and a sha512");
  }
  if (problems.length > 0) throw new AuthorizationError("MANIFEST_MALFORMED", problems);
  if (
    !isRecord(manifest.main) ||
    !Array.isArray(manifest.main.rules) ||
    manifest.main.rules.length === 0 ||
    !isRecord(manifest.main.ci)
  ) {
    throw new AuthorizationError("MANIFEST_UNPROTECTED", [
      "the release manifest does not record main's protection and CI evidence",
    ]);
  }
  const update = parseUpdateFacts(manifest.update, manifest.version);
  return Object.freeze({
    assets: Object.freeze(
      assets.map((asset) => Object.freeze({ name: asset.name, sha256: asset.sha256 })),
    ),
    base: manifest.base,
    commit: manifest.commit,
    packages: Object.freeze(
      packages.map((entry) =>
        Object.freeze({ integrity: entry.integrity, name: entry.name, version: entry.version }),
      ),
    ),
    prerelease: manifest.prerelease,
    repository: manifest.repository,
    tag: manifest.tag,
    ...(update === undefined ? {} : { update }),
    version: manifest.version,
  });
}

// --- What a release states about being updated to -----------------------------------------------

/** The images an update may change while it can still be undone (ADR 0152 §4). */
export const UPDATE_IMAGES = Object.freeze(["object-storage", "postgres"]);
/** One plain sentence: letters, digits and simple punctuation, for a terminal and a page alike. */
const UPDATE_SENTENCE = /^[A-Z0-9][A-Za-z0-9 .,:;'()/-]{0,198}\.$/u;

/** A version whose place among others is certain: Semantic Versioning 2.0.0 §9, without build metadata. In
 * any other spelling two different ones could count as the same (`1.0.0-rc.1` and `1.0.0-rc.01`). */
const ORDERED_VERSION =
  /^(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}(?:-(?:0|[1-9][0-9]*|[0-9]*[A-Za-z][0-9A-Za-z]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[A-Za-z][0-9A-Za-z]*))*)?$/u;

/** Which of two parts of a version comes first: numbers by their value, however long, and before words;
 * words in ASCII order. Negative, 0 or positive. */
const comparePart = (left, right) => {
  const [leftNumber, rightNumber] = [left, right].map((part) => /^[0-9]+$/u.test(part));
  if (leftNumber !== rightNumber) return leftNumber ? -1 : 1;
  if (leftNumber && left.length !== right.length) return left.length - right.length;
  return left === right ? 0 : left < right ? -1 : 1;
};

/**
 * Whether one release comes before another, by the precedence of Semantic Versioning 2.0.0 §11, the rule the
 * installer's own `version_order` follows: a prerelease before its release, and two of one version part by part, the
 * shorter first when it is the beginning of the longer. False for a version that isn't exactly one, and for equals.
 */
export function releasePrecedes(earlier, later) {
  if (
    ![earlier, later].every(
      (version) => typeof version === "string" && ORDERED_VERSION.test(version),
    )
  ) {
    return false;
  }
  const [left, right] = [earlier, later].map((version) => {
    const [numbers, prerelease] = version.split("-");
    return { numbers: numbers.split("."), words: prerelease?.split(".") };
  });
  for (const [index, part] of left.numbers.entries()) {
    const order = comparePart(part, right.numbers[index]);
    if (order !== 0) return order < 0;
  }
  if (left.words === undefined || right.words === undefined) {
    return left.words !== undefined && right.words === undefined;
  }
  for (const [index, part] of left.words.entries()) {
    if (index >= right.words.length) return false;
    const order = comparePart(part, right.words[index]);
    if (order !== 0) return order < 0;
  }
  return left.words.length < right.words.length;
}

/**
 * What a release of Ekklesia states about being updated to (ADR 0152 §14), as `deploy/dashboard-update.json`
 * holds it and its release manifest carries it as `update`:
 *
 * - `from`: the versions whose Dashboard may update to it, each earlier than it (`releasePrecedes`): exactly
 *   those from which its own CI made the update, and undid it;
 * - `attended`: what an update to it does that can't be taken back, or that needs a person at the
 *   server, one sentence each. With any, only the terminal's attended way installs it;
 * - `previousImagesOpen`: which of UPDATE_IMAGES' previous images open what this release's wrote.
 *
 * Undefined for anything else. The release that is installed then has only the terminal's attended way to
 * it: a manifest that states nothing, or in a way this verifier doesn't know, never stops the release itself.
 */
export function parseUpdateFacts(value, version) {
  if (!isRecord(value) || typeof version !== "string" || !VERSION.test(version)) return undefined;
  const { attended, from, previousImagesOpen, ...rest } = value;
  const listOf = (list, valid, most) =>
    Array.isArray(list) &&
    list.length <= most &&
    new Set(list).size === list.length &&
    list.every((entry) => typeof entry === "string" && valid(entry));
  if (
    Object.keys(rest).length > 0 ||
    !listOf(from, (entry) => releasePrecedes(entry, version), 100) ||
    !listOf(attended, (entry) => UPDATE_SENTENCE.test(entry), 10) ||
    !listOf(previousImagesOpen, (entry) => UPDATE_IMAGES.includes(entry), UPDATE_IMAGES.length)
  ) {
    return undefined;
  }
  return Object.freeze({
    attended: Object.freeze([...attended]),
    from: Object.freeze([...from]),
    previousImagesOpen: Object.freeze([...previousImagesOpen]),
  });
}

// --- The statement ----------------------------------------------------------------------------

/**
 * The release authorization `authorize` signs: its subjects are the release manifest and every other
 * asset it covers, each by SHA-256; its predicate binds the composition, the publication evidence,
 * the classification and every `verify` result. Refuses evidence that disagrees with the manifest.
 *
 * - `assets`: every release asset but the manifest and the bundle, as `{ name, sha256 }`;
 * - `packages`: each package with its provenance, `{ name, version, integrity, provenance: {
 *   bundleSha256, transparencyLogIndex } }`, in the manifest's order;
 * - `verification`: `{ check, result }` for each `verify` result;
 * - `run`: the authorizing run, `{ id, attempt }`.
 */
export function authorizationStatement({
  manifestName,
  manifestBytes,
  assets,
  packages,
  verification,
  run,
}) {
  const manifest = parseReleaseManifest(manifestBytes);
  signerOf(manifest.repository);
  const predicate = {
    assets: [...assets]
      .map((asset) => ({ name: asset.name, sha256: asset.sha256 }))
      .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)),
    base: manifest.base,
    commit: manifest.commit,
    manifest: { name: manifestName, sha256: sha256(manifestBytes) },
    packages: packages.map((entry) => ({
      integrity: entry.integrity,
      name: entry.name,
      provenance: {
        bundleSha256: entry.provenance.bundleSha256,
        transparencyLogIndex: entry.provenance.transparencyLogIndex,
      },
      version: entry.version,
    })),
    prerelease: manifest.prerelease,
    releaseAuthorization: AUTHORIZATION_FORMAT,
    repository: manifest.repository,
    run: { attempt: run.attempt, id: run.id },
    tag: manifest.tag,
    verification: verification.map((entry) => ({ check: entry.check, result: entry.result })),
    version: manifest.version,
  };
  const statement = {
    _type: IN_TOTO_STATEMENT_V1,
    predicate,
    predicateType: AUTHORIZATION_PREDICATE_TYPE,
    subject: [
      { digest: { sha256: predicate.manifest.sha256 }, name: manifestName },
      ...predicate.assets.map((asset) => ({ digest: { sha256: asset.sha256 }, name: asset.name })),
    ],
  };
  const problems = statementProblems(statement, {
    assets: [],
    manifest,
    manifestName,
    manifestSha256: predicate.manifest.sha256,
    repository: manifest.repository,
  });
  if (problems.length > 0) throw new AuthorizationError("AUTHORIZATION_INCONSISTENT", problems);
  return statement;
}

/** The manifest's packages against its repository's: every one, each once, and no other. */
function trainProblems(manifest, repository, signer) {
  const names = manifest.packages.map((entry) => entry.name);
  const expected = new Set(signer.packages);
  if (
    new Set(names).size !== names.length ||
    names.length !== expected.size ||
    names.some((name) => !expected.has(name))
  ) {
    return [
      expected.size === 0
        ? `the release manifest names npm packages, which ${repository} never publishes`
        : `the release manifest does not name exactly ${repository}'s ${expected.size} packages, each once`,
    ];
  }
  return [];
}

function subjectMap(subjects) {
  if (!Array.isArray(subjects)) return undefined;
  const map = new Map();
  for (const subject of subjects) {
    if (
      !isRecord(subject) ||
      typeof subject.name !== "string" ||
      !isRecord(subject.digest) ||
      typeof subject.digest.sha256 !== "string" ||
      !HEX64.test(subject.digest.sha256) ||
      map.has(subject.name)
    ) {
      return undefined;
    }
    map.set(subject.name, subject.digest.sha256);
  }
  return map;
}

/**
 * What the statement must say, read only after its signature and its signer were verified: the
 * predicate agrees with the verified manifest, and the subjects are exactly the manifest and the
 * assets the predicate lists. `assets` are the files the caller uses, `{ name, sha256 }`.
 */
export function statementProblems(statement, expected) {
  const { manifest, manifestName, manifestSha256, repository } = expected;
  if (!isRecord(statement) || statement._type !== IN_TOTO_STATEMENT_V1) {
    return ["the attestation is not an in-toto v1 statement"];
  }
  if (statement.predicateType !== AUTHORIZATION_PREDICATE_TYPE) {
    return ["the attestation is not a release authorization"];
  }
  const predicate = statement.predicate;
  if (!isRecord(predicate) || predicate.releaseAuthorization !== AUTHORIZATION_FORMAT) {
    return ["the release authorization is not of a format this verifier knows"];
  }
  const problems = [];
  const same = (field, value, label) => {
    if (predicate[field] !== value) problems.push(`the authorization names another ${label}`);
  };
  same("repository", repository, "repository");
  same("version", manifest.version, "version than the release manifest");
  same("tag", manifest.tag, "tag than the release manifest");
  same("commit", manifest.commit, "release commit than the release manifest");
  same("base", manifest.base, "base commit than the release manifest");
  if (predicate.prerelease !== manifest.prerelease) {
    problems.push("the authorization classifies the release otherwise than its manifest");
  }
  if (
    !isRecord(predicate.manifest) ||
    predicate.manifest.name !== manifestName ||
    predicate.manifest.sha256 !== manifestSha256
  ) {
    problems.push("the authorization covers another release manifest");
  }
  // The assets: each once, never the manifest, and every asset the manifest seals.
  const assets = subjectMap(
    Array.isArray(predicate.assets)
      ? predicate.assets.map((asset) => ({
          digest: { sha256: isRecord(asset) ? asset.sha256 : undefined },
          name: isRecord(asset) ? asset.name : undefined,
        }))
      : undefined,
  );
  if (assets === undefined || assets.has(manifestName)) {
    problems.push("the authorization does not list its assets each once by SHA-256");
  } else {
    for (const sealed of manifest.assets) {
      if (assets.get(sealed.name) !== sealed.sha256) {
        problems.push(`the authorization does not cover the sealed asset ${sealed.name}`);
      }
    }
    for (const used of expected.assets) {
      if (assets.get(used.name) !== used.sha256) {
        problems.push(`the authorization does not cover ${used.name} as it was read`);
      }
    }
  }
  // The subjects: exactly the manifest and the listed assets.
  const subjects = subjectMap(statement.subject);
  if (
    subjects === undefined ||
    assets === undefined ||
    subjects.size !== assets.size + 1 ||
    subjects.get(manifestName) !== manifestSha256 ||
    [...assets].some(([name, digest]) => subjects.get(name) !== digest)
  ) {
    problems.push("the statement's subjects are not the release manifest and its listed assets");
  }
  let signer;
  try {
    signer = signerOf(repository);
  } catch {
    return [...problems, "the repository's releases are not ones this verifier knows"];
  }
  // The composition: exactly the packages its repository publishes, each once.
  problems.push(...trainProblems(manifest, repository, signer));
  // The publication evidence: the manifest's packages, each with its provenance.
  const packages = Array.isArray(predicate.packages) ? predicate.packages : [];
  if (
    !Array.isArray(predicate.packages) ||
    packages.length !== manifest.packages.length ||
    packages.some(
      (entry, index) =>
        !isRecord(entry) ||
        entry.name !== manifest.packages[index]?.name ||
        entry.version !== manifest.packages[index]?.version ||
        entry.integrity !== manifest.packages[index]?.integrity ||
        !isRecord(entry.provenance) ||
        typeof entry.provenance.bundleSha256 !== "string" ||
        !HEX64.test(entry.provenance.bundleSha256) ||
        typeof entry.provenance.transparencyLogIndex !== "string" ||
        !/^[0-9]{1,20}$/u.test(entry.provenance.transparencyLogIndex),
    )
  ) {
    problems.push("the authorization does not record each sealed package with its provenance");
  }
  // verify's results: each check once, every one a pass, and none the signer requires missing.
  const verification = Array.isArray(predicate.verification) ? predicate.verification : [];
  const checks = verification.map((entry) => (isRecord(entry) ? entry.check : undefined));
  if (
    verification.length === 0 ||
    !checks.every((check) => typeof check === "string" && CHECK.test(check)) ||
    new Set(checks).size !== checks.length
  ) {
    problems.push("the authorization does not record verify's results");
  } else {
    for (const entry of verification) {
      if (entry.result !== "pass") problems.push(`verify's ${entry.check} check did not pass`);
    }
    for (const required of signer.checks) {
      if (!checks.includes(required)) problems.push(`verify's ${required} check is not recorded`);
    }
  }
  if (
    !isRecord(predicate.run) ||
    typeof predicate.run.id !== "string" ||
    !RUN_NUMBER.test(predicate.run.id) ||
    typeof predicate.run.attempt !== "string" ||
    !RUN_NUMBER.test(predicate.run.attempt)
  ) {
    problems.push("the authorization does not name the run that signed it");
  }
  return problems;
}

// --- The signer -------------------------------------------------------------------------------

/** The certificate a release workflow run of `repository` gets for commit `base`, as gh reports it. */
export function expectedCertificate(repository, base) {
  const signer = signerOf(repository);
  const repositoryUri = `https://github.com/${repository}`;
  const workflow = `${repositoryUri}/${RELEASE_WORKFLOW}@${RELEASE_REF}`;
  return Object.freeze({
    buildConfigDigest: base,
    buildConfigURI: workflow,
    buildSignerDigest: base,
    buildSignerURI: workflow,
    buildTrigger: RELEASE_TRIGGER,
    issuer: GITHUB_ACTIONS_ISSUER,
    runnerEnvironment: GITHUB_HOSTED,
    sourceRepositoryDigest: base,
    sourceRepositoryIdentifier: signer.repositoryId,
    sourceRepositoryOwnerIdentifier: signer.ownerId,
    sourceRepositoryOwnerURI: `https://github.com/${repository.split("/")[0]}`,
    sourceRepositoryRef: RELEASE_REF,
    sourceRepositoryURI: repositoryUri,
    subjectAlternativeName: workflow,
  });
}

const CERTIFICATE_LABELS = Object.freeze({
  buildConfigDigest: "workflow commit",
  buildConfigURI: "workflow",
  buildSignerDigest: "signing workflow's commit",
  buildSignerURI: "signing workflow",
  buildTrigger: "trigger",
  issuer: "OIDC issuer",
  runnerEnvironment: "runner",
  sourceRepositoryDigest: "source commit",
  sourceRepositoryIdentifier: "repository ID",
  sourceRepositoryOwnerIdentifier: "owner ID",
  sourceRepositoryOwnerURI: "repository owner",
  sourceRepositoryRef: "source ref",
  sourceRepositoryURI: "source repository",
  subjectAlternativeName: "identity",
});

function organizations(distinguishedName) {
  return typeof distinguishedName === "string"
    ? distinguishedName
        .split(",")
        .filter((part) => part.startsWith("O="))
        .map((part) => part.slice(2))
    : [];
}

/**
 * gh's verified result, judged: one attestation, a public-good certificate whose every identity
 * field is the release workflow's at the base commit, a transparency log time, and a statement that
 * agrees with the release. Returns the problems and, when there are none, the authorizing run.
 */
export function verifiedProblems(results, expected) {
  if (!Array.isArray(results) || results.length !== 1) {
    return { problems: ["the bundle does not hold exactly one verified attestation"] };
  }
  const result = isRecord(results[0]) ? results[0].verificationResult : undefined;
  const certificate = isRecord(result?.signature) ? result.signature.certificate : undefined;
  if (!isRecord(certificate)) return { problems: ["gh reported no signing certificate"] };
  const problems = [];
  const organization = organizations(certificate.certificateIssuer);
  if (organization.length !== 1 || organization[0] !== PUBLIC_GOOD_ORGANIZATION) {
    problems.push("the certificate was not issued by Sigstore's public-good authority");
  }
  for (const [field, value] of Object.entries(
    expectedCertificate(expected.repository, expected.manifest.base),
  )) {
    if (certificate[field] !== value) {
      problems.push(`the signing certificate names another ${CERTIFICATE_LABELS[field]}`);
    }
  }
  const run = new RegExp(
    `^https://github\\.com/${expected.repository.replace(/[.]/gu, "\\.")}/actions/runs/([1-9][0-9]{0,19})/attempts/([1-9][0-9]{0,19})$`,
    "u",
  ).exec(typeof certificate.runInvocationURI === "string" ? certificate.runInvocationURI : "");
  if (run === null) problems.push("the signing certificate names no run of this repository");
  const timestamps = Array.isArray(result.verifiedTimestamps) ? result.verifiedTimestamps : [];
  if (!timestamps.some((timestamp) => isRecord(timestamp) && timestamp.type === "Tlog")) {
    problems.push("the signature has no verified transparency log time");
  }
  problems.push(...statementProblems(result.statement, expected));
  const predicateRun = isRecord(result.statement?.predicate?.run)
    ? result.statement.predicate.run
    : {};
  if (run !== null && (predicateRun.id !== run[1] || predicateRun.attempt !== run[2])) {
    problems.push("the authorization names another run than the one that signed it");
  }
  return problems.length > 0
    ? { problems }
    : { problems, run: Object.freeze({ attempt: run[2], id: run[1] }) };
}

// --- Running the verifier ---------------------------------------------------------------------

/** gh's arguments: every policy flag, and no other trust root. */
export function verifierArguments({ manifestPath, bundlePath, repository, base }) {
  signerOf(repository);
  if (!HEX40.test(base)) throw new AuthorizationError("MANIFEST_MALFORMED");
  return [
    "attestation",
    "verify",
    manifestPath,
    "--bundle",
    bundlePath,
    "--hostname",
    "github.com",
    "--repo",
    repository,
    "--signer-workflow",
    `github.com/${repository}/${RELEASE_WORKFLOW}@${RELEASE_REF}`,
    "--cert-oidc-issuer",
    GITHUB_ACTIONS_ISSUER,
    "--source-ref",
    RELEASE_REF,
    "--source-digest",
    base,
    "--signer-digest",
    base,
    "--deny-self-hosted-runners",
    "--predicate-type",
    AUTHORIZATION_PREDICATE_TYPE,
    "--digest-alg",
    "sha256",
    "--format",
    "json",
  ];
}

/**
 * The public certificate authorities gh reaches Sigstore's TUF repository with: Node's own, as every
 * other request here uses. gh has none of its own, and the image the installer runs this in holds none
 * for the system. They only carry the connection: what comes over it is trusted by its signatures.
 */
const authoritiesFile = (home) => path.join(home, "certificate-authorities.pem");

/**
 * gh's whole environment: no credential, no configuration, no update check or telemetry, the TUF
 * state in `trustState`, and every host but Sigstore's TUF repository sent to a proxy that refuses
 * every connection.
 */
export function verifierEnvironment(home, trustState) {
  const nowhere = "http://127.0.0.1:0";
  return {
    DO_NOT_TRACK: "1",
    GH_CONFIG_DIR: path.join(home, "gh"),
    GH_HOST: "github.com",
    GH_NO_EXTENSION_UPDATE_NOTIFIER: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
    GH_PROMPT_DISABLED: "1",
    GH_TELEMETRY: "disabled",
    HOME: home,
    HTTP_PROXY: nowhere,
    HTTPS_PROXY: nowhere,
    NO_COLOR: "1",
    NO_PROXY: SIGSTORE_TUF_HOST,
    PATH: "/usr/bin:/bin",
    SSL_CERT_FILE: authoritiesFile(home),
    XDG_CACHE_HOME: trustState,
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_DATA_HOME: path.join(home, "data"),
    XDG_STATE_HOME: path.join(home, "state"),
  };
}

function run(command, args, { cwd, env, timeoutMs, limit }) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const out = [];
    const err = [];
    let size = 0;
    let overflow = false;
    const take = (chunks) => (chunk) => {
      size += chunk.length;
      if (size > limit) {
        overflow = true;
        child.kill("SIGKILL");
        return;
      }
      chunks.push(chunk);
    };
    child.stdout.on("data", take(out));
    child.stderr.on("data", take(err));
    const timer = setTimeout(() => {
      overflow = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.on("error", () => {
      clearTimeout(timer);
      resolve({ exitCode: -1, overflow, stderr: "", stdout: "" });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        exitCode: code ?? -1,
        overflow,
        stderr: Buffer.concat(err).toString("utf8"),
        stdout: Buffer.concat(out).toString("utf8"),
      });
    });
  });
}

async function readBounded(file, limit, missingCode) {
  const info = await stat(file).catch(() => undefined);
  if (info === undefined || !info.isFile()) throw new AuthorizationError(missingCode);
  if (info.size > limit) throw new AuthorizationError("TOO_LARGE");
  return readFile(file);
}

/** Checks the archive against its pin and unpacks its `gh` into `directory`. */
export async function unpackVerifier(archivePath, directory, archive = verifierArchive()) {
  if (archive === undefined) throw new AuthorizationError("VERIFIER_UNAVAILABLE");
  const bytes = await readBounded(archivePath, LIMITS.verifierArchiveBytes, "VERIFIER_UNAVAILABLE");
  if (sha256(bytes) !== archive.sha256) throw new AuthorizationError("VERIFIER_MISMATCH");
  const member = `${archive.file.replace(/\.tar\.gz$/u, "")}/bin/gh`;
  const copy = path.join(directory, archive.file);
  await writeFile(copy, bytes, { mode: 0o600 });
  const unpacked = await run(
    "tar",
    ["-xzf", copy, "-C", directory, "--no-same-owner", "--no-same-permissions", member],
    { cwd: directory, env: { PATH: "/usr/bin:/bin" }, limit: 1024 * 1024, timeoutMs: 60_000 },
  );
  await rm(copy, { force: true });
  if (unpacked.exitCode !== 0) throw new AuthorizationError("VERIFIER_UNAVAILABLE");
  return path.join(directory, member);
}

function refusalCode(stderr) {
  return /no valid Sigstore verifiers could be initialized|failed to (create|get) (TUF|trusted root)/u.test(
    stderr,
  )
    ? "TRUST_ROOT_UNAVAILABLE"
    : "AUTHORIZATION_REFUSED";
}

/**
 * Verifies a release's authorization with the pinned verifier. `assets` are the paths of the other
 * release files the caller uses. Returns what the verified authorization and manifest say, with the
 * SHA-256 of each asset as it was verified: a caller uses a file only with that SHA-256.
 *
 * The manifest and the bundle are each read once, and gh verifies a private copy of those bytes, so
 * what was parsed is what was verified, whatever later happens to the paths it was given.
 */
export async function verifyReleaseAuthorization({
  verifierArchive: archivePath,
  trustState,
  repository,
  version,
  manifestPath,
  bundlePath,
  assets = [],
}) {
  signerOf(repository);
  const manifestBytes = await readBounded(manifestPath, LIMITS.manifestBytes, "MANIFEST_MISSING");
  const bundleBytes = await readBounded(bundlePath, LIMITS.bundleBytes, "BUNDLE_MISSING");
  const manifest = parseReleaseManifest(manifestBytes);
  if (manifest.repository !== repository) {
    throw new AuthorizationError("MANIFEST_MISMATCH", [
      "the release manifest names another repository",
    ]);
  }
  if (manifest.version !== version) {
    throw new AuthorizationError("MANIFEST_MISMATCH", [
      "the release manifest is for another version",
    ]);
  }
  const used = [];
  for (const asset of assets) {
    const bytes = await readFile(asset).catch(() => {
      throw new AuthorizationError("ASSET_MISSING");
    });
    used.push(Object.freeze({ name: path.basename(asset), sha256: sha256(bytes) }));
  }
  await mkdir(trustState, { recursive: true, mode: 0o700 });
  const work = await mkdtemp(path.join(os.tmpdir(), "ekklesia-verifier-"));
  try {
    const home = path.join(work, "home");
    await mkdir(home, { mode: 0o700 });
    await writeFile(authoritiesFile(home), `${rootCertificates.join("\n")}\n`, {
      flag: "wx",
      mode: 0o400,
    });
    // The bytes read above, in this run's own directory, under the manifest's own name.
    const read = path.join(work, "release");
    await mkdir(read, { mode: 0o700 });
    const manifestCopy = path.join(read, path.basename(manifestPath));
    const bundleCopy = path.join(work, "authorization.sigstore.json");
    await writeFile(manifestCopy, manifestBytes, { flag: "wx", mode: 0o400 });
    await writeFile(bundleCopy, bundleBytes, { flag: "wx", mode: 0o400 });
    const gh = await unpackVerifier(archivePath, work);
    const result = await run(
      gh,
      verifierArguments({
        base: manifest.base,
        bundlePath: bundleCopy,
        manifestPath: manifestCopy,
        repository,
      }),
      {
        cwd: home,
        env: verifierEnvironment(home, trustState),
        limit: LIMITS.verifierOutputBytes,
        timeoutMs: LIMITS.verifierMs,
      },
    );
    if (result.overflow) throw new AuthorizationError("VERIFIER_FAILED");
    if (result.exitCode !== 0) throw new AuthorizationError(refusalCode(result.stderr));
    let results;
    try {
      results = JSON.parse(result.stdout);
    } catch {
      throw new AuthorizationError("VERIFIER_FAILED");
    }
    const verdict = verifiedProblems(results, {
      assets: used,
      manifest,
      manifestName: path.basename(manifestPath),
      manifestSha256: sha256(manifestBytes),
      repository,
    });
    if (verdict.problems.length > 0) {
      throw new AuthorizationError("AUTHORIZATION_MISMATCH", verdict.problems);
    }
    return Object.freeze({
      assets: Object.freeze(used),
      base: manifest.base,
      commit: manifest.commit,
      manifestSha256: sha256(manifestBytes),
      prerelease: manifest.prerelease,
      repository,
      run: verdict.run,
      tag: manifest.tag,
      ...(manifest.update === undefined ? {} : { update: manifest.update }),
      version: manifest.version,
    });
  } finally {
    await rm(work, { force: true, recursive: true });
  }
}

/** Downloads this machine's pinned verifier archive to `out`, only if it matches its pin. */
export async function acquireVerifier(out, { ca } = {}) {
  const archive = verifierArchive();
  if (archive === undefined) throw new AuthorizationError("VERIFIER_UNAVAILABLE");
  let bytes;
  try {
    bytes = await downloadReleaseAsset({
      ca,
      file: archive.file,
      limit: LIMITS.verifierArchiveBytes,
      repository: VERIFIER.repository,
      tag: `v${VERIFIER.version}`,
    });
  } catch (error) {
    throw new AuthorizationError(
      error instanceof GitHubReleaseError ? `DOWNLOAD_${error.code}` : "VERIFIER_UNAVAILABLE",
    );
  }
  if (sha256(bytes) !== archive.sha256) throw new AuthorizationError("VERIFIER_MISMATCH");
  await writeFile(out, bytes, { mode: 0o644 });
  return archive;
}

const RELEASE_READ_CODES = Object.freeze({
  NOT_FOUND: "ASSET_MISSING",
});

/**
 * Reads release v<version> of `repository` from GitHub's fixed origins, downloads its manifest, its
 * bundle and each asset named in `assets` into `out` (an empty directory), and verifies its release
 * authorization with every one of those assets. Each download must have the SHA-256 GitHub's release
 * lists for it, as well as the one the authorization attests. Returns what the verified release is,
 * and each named asset's `{ name, sha256 }`.
 */
export async function fetchRelease({
  verifierArchive: archivePath,
  trustState,
  repository,
  version,
  out,
  ca,
  assets = [],
  deadlineMs,
}) {
  signerOf(repository);
  if (typeof version !== "string" || !VERSION.test(version)) throw new AuthorizationError("USAGE");
  const reserved = new Set([RELEASE_MANIFEST_NAME, AUTHORIZATION_BUNDLE_NAME]);
  if (
    !assets.every(
      (name) => ASSET_NAME.test(name) && !name.startsWith(".") && !reserved.has(name),
    ) ||
    new Set(assets).size !== assets.length
  ) {
    throw new AuthorizationError("USAGE");
  }
  const tag = `v${version}`;
  const wanted = [
    { limit: LIMITS.manifestBytes, name: RELEASE_MANIFEST_NAME },
    { limit: LIMITS.bundleBytes, name: AUTHORIZATION_BUNDLE_NAME },
    ...assets.map((name) => ({ limit: LIMITS.assetBytes, name })),
  ];
  const refusal = (error) =>
    error instanceof GitHubReleaseError
      ? new AuthorizationError(
          RELEASE_READ_CODES[error.code] ?? error.code,
          error.asset === undefined ? [] : [`release asset ${error.asset}`],
        )
      : new AuthorizationError("FAILED");
  let listed;
  try {
    listed = await readRelease({ ca, deadlineMs, repository, tag, wanted });
  } catch (error) {
    throw refusal(error);
  }
  const saved = new Map();
  for (const { limit, name } of wanted) {
    let file;
    try {
      file = await saveReleaseAsset({
        ca,
        deadlineMs,
        file: name,
        limit,
        path: path.join(out, name),
        repository,
        tag,
      });
    } catch (error) {
      await rm(path.join(out, name), { force: true });
      const failure = refusal(error);
      throw failure.problems.length > 0
        ? failure
        : new AuthorizationError(failure.code, [`release asset ${name}`]);
    }
    if (file.sha256 !== listed.get(name).sha256) {
      throw new AuthorizationError("ASSET_DIGEST_MISMATCH", [
        `release asset ${name} is not the file GitHub's release lists`,
      ]);
    }
    saved.set(name, file.sha256);
  }
  const verified = await verifyReleaseAuthorization({
    assets: assets.map((name) => path.join(out, name)),
    bundlePath: path.join(out, AUTHORIZATION_BUNDLE_NAME),
    manifestPath: path.join(out, RELEASE_MANIFEST_NAME),
    repository,
    trustState,
    verifierArchive: archivePath,
    version,
  });
  // What was verified is what was downloaded, at GitHub's digest; the caller uses only that.
  if (verified.assets.some((asset) => saved.get(asset.name) !== asset.sha256)) {
    throw new AuthorizationError("ASSET_DIGEST_MISMATCH", [
      "a release asset changed between its download and its verification",
    ]);
  }
  return verified;
}

/**
 * This machine's pinned archive in `directory`: the one there when it matches its pin, or else one
 * downloaded, kept only if it matches. Returns the archive's pin.
 */
export async function ensureVerifier(directory, { ca } = {}) {
  const archive = verifierArchive();
  if (archive === undefined) throw new AuthorizationError("VERIFIER_UNAVAILABLE");
  const target = path.join(directory, archive.file);
  const present = await readBounded(
    target,
    LIMITS.verifierArchiveBytes,
    "VERIFIER_UNAVAILABLE",
  ).catch(() => undefined);
  if (present !== undefined && sha256(present) === archive.sha256) return archive;
  const incoming = path.join(directory, `.${archive.file}.incoming`);
  await rm(incoming, { force: true });
  await acquireVerifier(incoming, { ca });
  await rename(incoming, target);
  return archive;
}

// --- The command line -------------------------------------------------------------------------

const VERIFY_OPTIONS = Object.freeze({
  "--asset": "assets",
  "--bundle": "bundlePath",
  "--manifest": "manifestPath",
  "--repository": "repository",
  "--trust-state": "trustState",
  "--verifier": "verifierArchive",
  "--version": "version",
});

const RELEASE_OPTIONS = Object.freeze({
  "--asset": "assets",
  "--ca": "ca",
  "--out": "out",
  "--repository": "repository",
  "--trust-state": "trustState",
  "--verifier": "verifierArchive",
  "--version": "version",
});

/** Each required option exactly once, `--asset` any number of times, the optional ones at most once. */
function parseOptions(argv, known, optional = []) {
  const options = { assets: [] };
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    const key = Object.hasOwn(known, flag) ? known[flag] : undefined;
    if (key === undefined || value === undefined || value.startsWith("--")) {
      throw new AuthorizationError("USAGE");
    }
    if (key === "assets") options.assets.push(value);
    else if (Object.hasOwn(options, key)) throw new AuthorizationError("USAGE");
    else options[key] = value;
  }
  for (const key of Object.values(known)) {
    if (key !== "assets" && !optional.includes(key) && options[key] === undefined) {
      throw new AuthorizationError("USAGE");
    }
  }
  return options;
}

/** `verify`'s options: each required one exactly once, `--asset` any number of times, nothing else. */
export function parseVerifyArguments(argv) {
  return parseOptions(argv, VERIFY_OPTIONS);
}

/** `release`'s options: as `verify`'s, with `--out`, an optional `--ca`, and assets by name. */
export function parseReleaseArguments(argv) {
  return parseOptions(argv, RELEASE_OPTIONS, ["ca"]);
}

/** What a verified release is, as `name=value` lines. */
function describe(verified) {
  return [
    "authorization=verified",
    `repository=${verified.repository}`,
    `version=${verified.version}`,
    `tag=${verified.tag}`,
    `commit=${verified.commit}`,
    `base=${verified.base}`,
    `prerelease=${verified.prerelease}`,
    `manifest-sha256=${verified.manifestSha256}`,
    ...(verified.update === undefined
      ? []
      : [
          "update=stated",
          ...verified.update.from.map((version) => `update-from=${version}`),
          ...verified.update.attended.map((sentence) => `update-attended=${sentence}`),
          ...verified.update.previousImagesOpen.map((image) => `update-opens=${image}`),
        ]),
    `run=${verified.run.id}/${verified.run.attempt}`,
    ...(verified.assets ?? []).map((asset) => `asset=${asset.name} ${asset.sha256}`),
  ].join("\n");
}

async function readCa(file) {
  return readBounded(file, LIMITS.manifestBytes, "CA_UNREADABLE");
}

/**
 * The command line `main` runs, read without running anything. `acquire <archive>` writes the pinned
 * archive to that file, as the release workflow gives it; `ensure <directory> [<CA file>]` keeps it in
 * that directory, as an installer gives it; `verify` and `release` take their options. Anything else
 * is USAGE. The release workflow's tests read its own invocations with this, so a command it gives
 * that this file no longer accepts fails before a release does.
 */
export function parseCommandLine(argv) {
  if (argv[0] === "acquire" && argv.length === 2) {
    return { command: "acquire", archive: argv[1] };
  }
  if (argv[0] === "ensure" && (argv.length === 2 || argv.length === 3)) {
    return { command: "ensure", directory: argv[1], ca: argv[2] };
  }
  if (argv[0] === "verify") {
    return { command: "verify", options: parseVerifyArguments(argv.slice(1)) };
  }
  if (argv[0] === "release") {
    return { command: "release", options: parseReleaseArguments(argv.slice(1)) };
  }
  throw new AuthorizationError("USAGE");
}

async function main(argv) {
  const report = (error) => {
    const code = error instanceof AuthorizationError ? error.code : "FAILED";
    console.error(`release-authorization: ${code}`);
    for (const problem of error instanceof AuthorizationError ? error.problems : []) {
      console.error(`release-authorization: ${problem}`);
    }
    return code === "USAGE" ? 64 : 1;
  };
  try {
    const line = parseCommandLine(argv);
    if (line.command === "acquire" || line.command === "ensure") {
      const archive =
        line.command === "acquire"
          ? await acquireVerifier(line.archive)
          : await ensureVerifier(line.directory, {
              ca: line.ca === undefined ? undefined : await readCa(line.ca),
            });
      console.log(
        `verifier=gh ${VERIFIER.version}\narchive=${archive.file}\nsha256=${archive.sha256}`,
      );
      return 0;
    }
    if (line.command === "verify") {
      console.log(describe(await verifyReleaseAuthorization(line.options)));
      return 0;
    }
    const ca = line.options.ca === undefined ? undefined : await readCa(line.options.ca);
    console.log(describe(await fetchRelease({ ...line.options, ca })));
    return 0;
  } catch (error) {
    return report(error);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
