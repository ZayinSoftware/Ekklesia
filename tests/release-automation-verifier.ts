/**
 * The pinned verifier's stand-in for the release automation proof (`pnpm test:release-automation`)
 * only. The proof starts every release tool process with `--import` of this file, and nothing else
 * loads it.
 *
 * The disposable GitHub has no Sigstore, so the authorizations the proof makes are stand-in bundles
 * that nothing signed (`standInBundle`). Wherever the release tool imports
 * `deploy/scripts/release-authorization.mjs`, it gets the real module with two functions replaced:
 * `acquireVerifier`, which downloads the pinned GitHub CLI, and `verifyReleaseAuthorization`, which
 * runs it (`release-automation-verifier-stand-in.ts`). The stand-in checks everything but the
 * signature, with the real module's own checks. The signature is the real verifier's to check, and
 * `pnpm test:release-authorization`, which the proof runs first, proves it against a test Sigstore.
 * The release tool itself has no way to skip verification (ADR 0108 §18, §20).
 */
import { registerHooks } from "node:module";

const STAND_IN = new URL("./release-automation-verifier-stand-in.ts", import.meta.url).href;
const VERIFIER_MODULE = "/deploy/scripts/release-authorization.mjs";
const WRAPPED = `${STAND_IN}?wrap=`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);
    const parent = context.parentURL;
    // A process started on the module itself, and the stand-in's own imports, get the real one.
    if (
      parent === undefined ||
      parent.startsWith(STAND_IN) ||
      !new URL(resolved.url).pathname.endsWith(VERIFIER_MODULE)
    ) {
      return resolved;
    }
    return {
      format: "module",
      shortCircuit: true,
      url: `${WRAPPED}${encodeURIComponent(resolved.url)}`,
    };
  },
  load(url, context, nextLoad) {
    if (!url.startsWith(WRAPPED)) return nextLoad(url, context);
    const real = decodeURIComponent(url.slice(WRAPPED.length));
    const standIn = `${STAND_IN}?real=${encodeURIComponent(real)}`;
    // Every export of the module the release tool asked for, but these two.
    return {
      format: "module",
      shortCircuit: true,
      source: [
        `export * from ${JSON.stringify(real)};`,
        `export { acquireVerifier, verifyReleaseAuthorization } from ${JSON.stringify(standIn)};`,
        "",
      ].join("\n"),
    };
  },
});
