/**
 * The two functions of `deploy/scripts/release-authorization.mjs` that the release automation
 * proof replaces (`release-automation-verifier.ts`), for stand-in bundles that nothing signed. The
 * module they stand in for is the one the release tool imported, named by `?real=`.
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

type VerifierModule = typeof import("../deploy/scripts/release-authorization.mjs");

const realUrl = new URL(import.meta.url).searchParams.get("real");
if (realUrl === null) {
  throw new Error("The verifier stand-in is loaded only through release-automation-verifier.ts.");
}
const real = (await import(realUrl)) as VerifierModule;
const { AuthorizationError, parseReleaseManifest, sha256, statementProblems } = real;

/** Nothing to download: the stand-in runs no verifier. */
export async function acquireVerifier(out: string): ReturnType<VerifierModule["acquireVerifier"]> {
  await writeFile(out, "");
  return { file: "stand-in", sha256: sha256("") };
}

async function bytesOf(file: string, code: string): Promise<Buffer> {
  try {
    return await readFile(file);
  } catch {
    throw new AuthorizationError(code);
  }
}

/**
 * What the real verifier checks, but the signature: the manifest is one this module reads, of this
 * repository and version, and the statement the bundle carries is exactly the authorization of that
 * manifest and these assets, by the module's own `statementProblems`.
 */
export async function verifyReleaseAuthorization(
  options: Parameters<VerifierModule["verifyReleaseAuthorization"]>[0],
): ReturnType<VerifierModule["verifyReleaseAuthorization"]> {
  const manifestBytes = await bytesOf(options.manifestPath, "MANIFEST_MISSING");
  const bundleBytes = await bytesOf(options.bundlePath, "BUNDLE_MISSING");
  const manifest = parseReleaseManifest(manifestBytes);
  if (manifest.repository !== options.repository || manifest.version !== options.version) {
    throw new AuthorizationError("MANIFEST_MISMATCH");
  }
  const used = [];
  for (const asset of options.assets ?? []) {
    used.push({
      name: path.basename(asset),
      sha256: sha256(await bytesOf(asset, "ASSET_MISSING")),
    });
  }
  let statement: { predicate?: { run?: { id: string; attempt: string } } };
  try {
    const bundle = JSON.parse(bundleBytes.toString("utf8"));
    statement = JSON.parse(Buffer.from(bundle.dsseEnvelope.payload, "base64").toString("utf8"));
  } catch {
    throw new AuthorizationError("VERIFIER_FAILED");
  }
  const problems = statementProblems(statement, {
    assets: used,
    manifest,
    manifestName: path.basename(options.manifestPath),
    manifestSha256: sha256(manifestBytes),
    repository: options.repository,
  });
  if (problems.length > 0) throw new AuthorizationError("AUTHORIZATION_MISMATCH", problems);
  return {
    assets: used,
    base: manifest.base,
    commit: manifest.commit,
    manifestSha256: sha256(manifestBytes),
    prerelease: manifest.prerelease,
    repository: options.repository,
    run: statement.predicate?.run as { id: string; attempt: string },
    tag: manifest.tag,
    version: manifest.version,
  };
}
