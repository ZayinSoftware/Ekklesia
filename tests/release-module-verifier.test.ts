import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AuthorizationError,
  type fetchRelease,
  RELEASE_MANIFEST_NAME,
} from "../deploy/scripts/release-authorization.mjs";
import type { ReleaseObject } from "../scripts/release-github.ts";
import {
  modulePackages,
  type PinnedVerifierParts,
  pinnedModuleVerifier,
} from "../scripts/release-module-verifier.ts";

/**
 * The module-ranges gate's verifier (R3b; ADR 0108 §12, §19 requirement 2): a module's GitHub
 * release counts only once the pinned verifier has verified its authorization, and its range is
 * read from the module manifest inside the package that authorization covers. The pinned verifier
 * itself (`fetchRelease`) is proved against signed releases by `tests/release-authorization.*` and
 * the installer's `releases` part; here it is a stand-in, so what the gate does with its answer is
 * judged on its own.
 */

const SIGNAGE = "ZayinSoftware/Signage";
const VERSION = "0.4.0";
const PACKAGE = `signage-${VERSION}-linux-x64-glibc.tar.gz`;
const SIX = [
  PACKAGE,
  `${PACKAGE}.sha256`,
  `signage-${VERSION}-linux-x64-glibc-corresponding-source.tar.gz`,
  `signage-${VERSION}-linux-x64-glibc-corresponding-source.tar.gz.sha256`,
  `signage-${VERSION}-linux-x64-glibc.redistribution.json`,
  `signage-${VERSION}-linux-x64-glibc.source-notice.txt`,
];
const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

let scratch: string;
let packageBytes: Buffer;
let moduleManifest: Buffer;

/** A Module Package holding `<id>/ekklesia.module.json`, as the canonical packager lays it out. */
async function modulePackage(files: Record<string, string>): Promise<Buffer> {
  const root = await mkdtemp(path.join(scratch, "package-"));
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, "tree", name)), { recursive: true });
    await writeFile(path.join(root, "tree", name), text);
  }
  const out = path.join(root, "package.tar.gz");
  // Its members are named `<id>/...`, as Signage's release tooling reads them.
  const tops = [...new Set(Object.keys(files).map((name) => name.split("/")[0] as string))];
  await promisify(execFile)("tar", ["-czf", out, "-C", path.join(root, "tree"), "--", ...tops]);
  return readFile(out);
}

const listed = (tag: string, names: readonly string[] = SIX): ReleaseObject => ({
  assets: names.map((name, index) => ({
    browser_download_url: `https://github.com/${SIGNAGE}/releases/download/${tag}/${name}`,
    id: index + 1,
    name,
    size: 1,
  })),
  body: null,
  draft: false,
  id: 1,
  name: tag,
  prerelease: false,
  tag_name: tag,
});

interface StandIn {
  readonly parts: PinnedVerifierParts;
  readonly calls: {
    readonly acquired: number;
    readonly fetched: Parameters<typeof fetchRelease>[0][];
  };
}

/**
 * The pinned verifier, standing in: it "verifies" by writing what a verified release's directory
 * holds, the package `bytes` at the digest it reports, or refuses as `refusal`.
 */
function standIn(
  options: {
    bytes?: Buffer;
    reported?: string;
    refusal?: AuthorizationError;
    unobtainable?: boolean;
    repository?: string;
  } = {},
): StandIn {
  const calls = { acquired: 0, fetched: [] as Parameters<typeof fetchRelease>[0][] };
  const parts: PinnedVerifierParts = {
    ensureVerifier: async (directory) => {
      calls.acquired += 1;
      if (options.unobtainable === true) throw new AuthorizationError("VERIFIER_MISMATCH");
      await writeFile(path.join(directory, "gh.tar.gz"), "pinned");
      return { file: "gh.tar.gz", sha256: "0".repeat(64) };
    },
    fetchRelease: async (request) => {
      calls.fetched.push(request);
      if (options.refusal !== undefined) throw options.refusal;
      const bytes = options.bytes ?? packageBytes;
      const manifest = Buffer.from("{}\n");
      await writeFile(path.join(request.out, RELEASE_MANIFEST_NAME), manifest);
      for (const name of request.assets ?? []) await writeFile(path.join(request.out, name), bytes);
      return {
        assets: (request.assets ?? []).map((name) => ({
          name,
          sha256: options.reported ?? sha256(bytes),
        })),
        base: "b".repeat(40),
        commit: "c".repeat(40),
        manifestSha256: sha256(manifest),
        prerelease: false,
        repository: options.repository ?? request.repository,
        run: { attempt: "1", id: "1" },
        tag: `v${request.version}`,
        version: request.version,
      };
    },
  };
  return { calls, parts };
}

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "ekklesia-module-verifier-"));
  moduleManifest = Buffer.from(
    `${JSON.stringify({ compatibility: { platform: ">=0.2.11 <0.4.0" }, id: "signage", version: VERSION }, null, 2)}\n`,
  );
  packageBytes = await modulePackage({
    "signage/ekklesia.module.json": moduleManifest.toString("utf8"),
    "signage/ekklesia.package.json": "{}\n",
  });
});
afterAll(async () => {
  await rm(scratch, { force: true, recursive: true });
});

async function verifierIn(stand: StandIn) {
  const directory = await mkdtemp(path.join(scratch, "run-"));
  return { directory, verify: pinnedModuleVerifier({ directory, parts: stand.parts }) };
}

describe("the module-ranges gate's verifier", () => {
  it("reads the range from the module manifest inside the package its authorization covers", async () => {
    const stand = standIn();
    const { directory, verify } = await verifierIn(stand);
    expect(await verify(SIGNAGE, listed(`v${VERSION}`))).toEqual({
      manifest: JSON.parse(moduleManifest.toString("utf8")),
      manifestSha256: sha256(moduleManifest),
      verified: true,
    });
    // The module's own repository and version, and only its package, through the pinned verifier
    // kept in the run's own directory; nothing of the release is left behind.
    expect(stand.calls.fetched).toEqual([
      {
        assets: [PACKAGE],
        out: path.join(directory, "release-1"),
        repository: SIGNAGE,
        trustState: path.join(directory, "trust"),
        verifierArchive: path.join(directory, "verifier", "gh.tar.gz"),
        version: VERSION,
      },
    ]);
    expect((await readdir(directory)).sort()).toEqual(["trust", "verifier"]);
    // The verifier is obtained once for every release the gate verifies.
    await verify(SIGNAGE, listed(`v${VERSION}`));
    expect(stand.calls.acquired).toBe(1);
  });

  it("verifies nothing for a repository it holds no identity for, and fetches nothing", async () => {
    const stand = standIn();
    const { verify } = await verifierIn(stand);
    expect(await verify("Someone/Signage", listed(`v${VERSION}`))).toEqual({
      reason:
        "Someone/Signage is not a repository whose release authorization this release can verify",
      verified: false,
    });
    expect(stand.calls).toEqual({ acquired: 0, fetched: [] });
  });

  it("refuses a release without exactly one Module Package of its version", async () => {
    const stand = standIn();
    const { verify } = await verifierIn(stand);
    for (const names of [
      SIX.slice(1),
      [...SIX, `signage-${VERSION}-any.tar.gz`],
      [`signage-0.3.9-linux-x64-glibc.tar.gz`],
    ]) {
      expect(await verify(SIGNAGE, listed(`v${VERSION}`, names))).toEqual({
        reason: "its release does not hold exactly one Module Package of its version",
        verified: false,
      });
    }
    expect(stand.calls.fetched).toEqual([]);
  });

  it("passes on the pinned verifier's refusal, as its code and fixed reasons", async () => {
    const { verify } = await verifierIn(
      standIn({
        refusal: new AuthorizationError("AUTHORIZATION_MISMATCH", [
          "the authorization does not cover signage-0.4.0-linux-x64-glibc.tar.gz as it was read",
        ]),
      }),
    );
    expect(await verify(SIGNAGE, listed(`v${VERSION}`))).toEqual({
      reason:
        "AUTHORIZATION_MISMATCH: the authorization does not cover signage-0.4.0-linux-x64-glibc.tar.gz as it was read",
      verified: false,
    });
    // Anything else is a fixed reason, never a raw message or path.
    const broken = standIn();
    const failing: PinnedVerifierParts = {
      ...broken.parts,
      fetchRelease: async () => {
        throw new Error("ENOENT: /home/someone/.cache/gh");
      },
    };
    const run = await mkdtemp(path.join(scratch, "run-"));
    expect(
      await pinnedModuleVerifier({ directory: run, parts: failing })(
        SIGNAGE,
        listed(`v${VERSION}`),
      ),
    ).toEqual({ reason: "the verification failed", verified: false });
  });

  it("refuses when the pinned verifier cannot be obtained", async () => {
    const stand = standIn({ unobtainable: true });
    const { verify } = await verifierIn(stand);
    expect(await verify(SIGNAGE, listed(`v${VERSION}`))).toEqual({
      reason: "the pinned verifier could not be obtained (VERIFIER_MISMATCH)",
      verified: false,
    });
    expect(stand.calls.fetched).toEqual([]);
  });

  it("uses the package only at the SHA-256 it was verified at", async () => {
    const { verify } = await verifierIn(standIn({ reported: "e".repeat(64) }));
    expect(await verify(SIGNAGE, listed(`v${VERSION}`))).toEqual({
      reason: "its Module Package is not the one its authorization covers",
      verified: false,
    });
  });

  it("refuses a verified release of another repository or version than asked", async () => {
    const { verify } = await verifierIn(standIn({ repository: "ZayinSoftware/Ekklesia" }));
    expect(await verify(SIGNAGE, listed(`v${VERSION}`))).toMatchObject({ verified: false });
  });

  it("refuses a package without its module's manifest, or with another module's", async () => {
    const without = await modulePackage({ "signage/ekklesia.package.json": "{}\n" });
    expect(
      await (await verifierIn(standIn({ bytes: without }))).verify(SIGNAGE, listed(`v${VERSION}`)),
    ).toEqual({
      reason: "its Module Package holds no readable signage/ekklesia.module.json",
      verified: false,
    });
    const other = await modulePackage({
      "signage/ekklesia.module.json": `${JSON.stringify({ id: "other", version: VERSION })}\n`,
    });
    expect(
      await (await verifierIn(standIn({ bytes: other }))).verify(SIGNAGE, listed(`v${VERSION}`)),
    ).toEqual({
      reason: "its Module Package's ekklesia.module.json is not module signage's",
      verified: false,
    });
    const malformed = await modulePackage({ "signage/ekklesia.module.json": "not json" });
    expect(
      await (await verifierIn(standIn({ bytes: malformed }))).verify(
        SIGNAGE,
        listed(`v${VERSION}`),
      ),
    ).toEqual({ reason: "its Module Package's ekklesia.module.json is not JSON", verified: false });
  });

  it("names a Module Package by its id, version and target, never another release file", () => {
    expect(modulePackages(SIX, VERSION)).toEqual([
      { file: PACKAGE, id: "signage", target: "linux-x64-glibc" },
    ]);
    expect(
      modulePackages(["example-0.1.0-any.tar.gz", "example-0.1.0x-any.tar.gz"], "0.1.0"),
    ).toEqual([{ file: "example-0.1.0-any.tar.gz", id: "example", target: "any" }]);
    expect(modulePackages(["my-module-1.0.0-rc.1-any.tar.gz"], "1.0.0-rc.1")).toEqual([
      { file: "my-module-1.0.0-rc.1-any.tar.gz", id: "my-module", target: "any" },
    ]);
    expect(
      modulePackages(["signage-0.4.0-linux-x64-glibc.zip", "../signage-0.4.0-any.tar.gz"], VERSION),
    ).toEqual([]);
  });
});
