import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as shipped from "../deploy/scripts/release-authorization.mjs";
import {
  AUTHORIZING_MODULE_RUN,
  AUTHORIZING_RUN,
  BASE,
  COMMIT,
  digests,
  MANIFEST_NAME,
  MODULE_REPOSITORY,
  MODULE_VERSION,
  moduleRelease,
  REPOSITORY,
  type Release,
  RUN,
  release,
  resealed,
  statement,
  VERSION,
} from "./release-authorization-fixture.ts";
import {
  type SignOptions,
  type TestSigstore,
  testSigstore,
  type WorkflowRun,
} from "./test-sigstore.ts";

/**
 * The release authorization's verifier, with the real pinned GitHub CLI (ADR 0108 §18): bundles
 * signed by a test Sigstore instance (§15) are verified by `gh attestation verify`, then judged by
 * deploy/scripts/release-authorization.mjs. The harness adds the test trust root only to its own copy
 * of the verifier; the shipped verifier is proved to refuse the same bundles.
 *
 * Run by `pnpm test:release-authorization`, which the release-automation job runs. It needs the
 * pinned archive: EKKLESIA_TEST_GH_ARCHIVE names one already downloaded, or it is downloaded from
 * GitHub here and checked against its pin.
 */

type Verifier = typeof shipped;

/** An archive already downloaded, to run this without downloading it again. */
const GIVEN_ARCHIVE = "EKKLESIA_TEST_GH_ARCHIVE";

let work: string;
let sigstore: TestSigstore;
let harness: Verifier;
let archive: string;
let trustedRoot: string;

beforeAll(async () => {
  work = await mkdtemp(path.join(os.tmpdir(), "ekklesia-authorization-"));
  archive = path.join(work, "gh.tar.gz");
  const given = process.env[GIVEN_ARCHIVE];
  if (given !== undefined && given !== "") await copyFile(given, archive);
  else await shipped.acquireVerifier(archive);
  sigstore = testSigstore();
  trustedRoot = path.join(work, "trusted_root.jsonl");
  await writeFile(trustedRoot, sigstore.trustedRoot);
  // The harness's copy: the shipped files, with the test trust root added to gh's arguments.
  const copy = path.join(work, "harness");
  await mkdir(copy);
  const scripts = new URL("../deploy/scripts/", import.meta.url);
  await copyFile(new URL("github-release.mjs", scripts), path.join(copy, "github-release.mjs"));
  const source = await readFile(new URL("release-authorization.mjs", scripts), "utf8");
  const anchor = /"--format",\s*"json",/gu;
  expect(source.match(anchor)?.length).toBe(1);
  await writeFile(
    path.join(copy, "release-authorization.mjs"),
    source.replace(
      anchor,
      (found) => `${found} "--custom-trusted-root", ${JSON.stringify(trustedRoot)},`,
    ),
  );
  harness = (await import(
    pathToFileURL(path.join(copy, "release-authorization.mjs")).href
  )) as Verifier;
}, 300_000);

afterAll(async () => {
  if (work !== undefined) await rm(work, { force: true, recursive: true });
});

let releases = 0;

interface Attempt {
  readonly subject?: Release;
  readonly signed?: Record<string, unknown>;
  readonly run?: WorkflowRun;
  readonly sign?: SignOptions;
  readonly bundle?: "missing";
  readonly afterSigning?: (directory: string) => Promise<void>;
  readonly repository?: string;
  readonly version?: string;
  readonly use?: readonly string[];
  readonly verifier?: Verifier;
}

/** Writes a release's files as an installer would have read them, and verifies its authorization. */
async function verify(attempt: Attempt = {}) {
  releases += 1;
  const directory = path.join(work, `release-${releases}`);
  await mkdir(directory);
  const subject = attempt.subject ?? release();
  await writeFile(path.join(directory, MANIFEST_NAME), subject.manifestBytes);
  for (const file of [...subject.sealed, ...subject.evidence]) {
    await writeFile(path.join(directory, file.name), file.bytes);
  }
  const bundle = path.join(directory, "ekklesia-release-authorization.sigstore.json");
  if (attempt.bundle !== "missing") {
    const signed = attempt.signed ?? statement(subject);
    await writeFile(
      bundle,
      JSON.stringify(sigstore.signStatement(signed, attempt.run ?? AUTHORIZING_RUN, attempt.sign)),
    );
  }
  await attempt.afterSigning?.(directory);
  try {
    return {
      verified: await (attempt.verifier ?? harness).verifyReleaseAuthorization({
        assets: (attempt.use ?? ["ekklesia-package-train.json"]).map((name) =>
          path.join(directory, name),
        ),
        bundlePath: bundle,
        manifestPath: path.join(directory, MANIFEST_NAME),
        repository: attempt.repository ?? REPOSITORY,
        trustState: path.join(directory, "trust-state"),
        verifierArchive: archive,
        version: attempt.version ?? VERSION,
      }),
    };
  } catch (error) {
    if (!(error instanceof Error && "code" in error)) throw error;
    return {
      code: error.code as string,
      problems: (error as { problems?: string[] }).problems ?? [],
    };
  }
}

const run = (changes: Partial<WorkflowRun>): WorkflowRun => ({ ...AUTHORIZING_RUN, ...changes });

describe("the release authorization, verified by the pinned gh", () => {
  it("verifies the release workflow's authorization and reports the verified release", async () => {
    const used = release().sealed.find((file) => file.name === "ekklesia-package-train.json");
    expect(await verify()).toEqual({
      verified: {
        assets: digests(used === undefined ? [] : [used]),
        base: BASE,
        commit: COMMIT,
        manifestSha256: createHash("sha256").update(release().manifestBytes).digest("hex"),
        prerelease: false,
        repository: REPOSITORY,
        run: RUN,
        tag: `v${VERSION}`,
        update: {
          attended: ["A sentence."],
          from: ["0.2.9", "0.2.10"],
          previousImagesOpen: ["postgres"],
        },
        version: VERSION,
      },
    });
    // A pre-release's classification comes from the verified manifest.
    const prerelease = release((manifest) => {
      manifest.prerelease = true;
    });
    expect(await verify({ subject: prerelease })).toMatchObject({ verified: { prerelease: true } });
  });

  it("refuses a missing bundle, a bad signature and a statement changed after signing", async () => {
    expect(await verify({ bundle: "missing" })).toMatchObject({ code: "BUNDLE_MISSING" });
    expect(await verify({ sign: { tamperSignature: true } })).toMatchObject({
      code: "AUTHORIZATION_REFUSED",
    });
    expect(
      await verify({
        sign: {
          tamperPayload: (changed) => {
            (changed.predicate as { prerelease: boolean }).prerelease = true;
          },
        },
      }),
    ).toMatchObject({ code: "AUTHORIZATION_REFUSED" });
  });

  it("refuses another workflow, another ref, another commit and a self-hosted runner", async () => {
    for (const changes of [
      { workflow: ".github/workflows/ci.yml" },
      { ref: "refs/heads/release-candidate" },
      { commit: "0".repeat(40) },
      { runner: "self-hosted" },
    ]) {
      expect(await verify({ run: run(changes) }), JSON.stringify(changes)).toMatchObject({
        code: "AUTHORIZATION_REFUSED",
      });
    }
    // The workflow called from another repository's: its signer is not the release workflow.
    expect(
      await verify({
        sign: {
          extensions: {
            buildSignerURI:
              "https://github.com/Someone/actions/.github/workflows/sign.yml@refs/heads/main",
          },
        },
      }),
    ).toMatchObject({ code: "AUTHORIZATION_MISMATCH" });
  });

  it("refuses a renamed, transferred or re-created repository, and another trigger", async () => {
    expect(
      await verify({ run: run({ repository: "ZayinSoftware/Ekklesia-Renamed" }) }),
    ).toMatchObject({
      code: "AUTHORIZATION_REFUSED",
    });
    // Same name, but not the repository or owner the installer pins: only the numeric IDs differ.
    expect(await verify({ run: run({ repositoryId: "999999999" }) })).toMatchObject({
      code: "AUTHORIZATION_MISMATCH",
      problems: ["the signing certificate names another repository ID"],
    });
    expect(await verify({ run: run({ ownerId: "1" }) })).toMatchObject({
      code: "AUTHORIZATION_MISMATCH",
      problems: ["the signing certificate names another owner ID"],
    });
    expect(await verify({ run: run({ trigger: "push" }) })).toMatchObject({
      code: "AUTHORIZATION_MISMATCH",
      problems: ["the signing certificate names another trigger"],
    });
    // Signage's own authorization never authorizes Ekklesia.
    expect(
      await verify({
        run: run({ repository: "ZayinSoftware/Signage", repositoryId: "1482795056" }),
      }),
    ).toMatchObject({ code: "AUTHORIZATION_REFUSED" });
  });

  it("refuses a wrong digest, for the manifest and for an asset the installer uses", async () => {
    expect(
      await verify({
        afterSigning: async (directory) => {
          const file = path.join(directory, MANIFEST_NAME);
          await writeFile(file, `${await readFile(file, "utf8")} `);
        },
      }),
    ).toMatchObject({ code: "AUTHORIZATION_REFUSED" });
    expect(
      await verify({
        afterSigning: async (directory) => {
          await writeFile(path.join(directory, "ekklesia-package-train.json"), "other\n");
        },
      }),
    ).toMatchObject({
      code: "AUTHORIZATION_MISMATCH",
      problems: ["the authorization does not cover ekklesia-package-train.json as it was read"],
    });
    // A file the authorization does not name at all.
    expect(
      await verify({
        afterSigning: async (directory) => {
          await writeFile(path.join(directory, "extra.tgz"), "extra\n");
        },
        use: ["extra.tgz"],
      }),
    ).toMatchObject({ code: "AUTHORIZATION_MISMATCH" });
  });

  it("refuses a manifest without main's protection record and an incomplete composition", async () => {
    // Signed exactly as authorize would, over a manifest that lacks the record.
    const unprotected = release((manifest) => {
      delete manifest.main;
    });
    const unprotectedStatement = statement(release());
    const manifestSubject = (unprotectedStatement.subject as { digest: { sha256: string } }[])[0];
    const digest = createHash("sha256").update(unprotected.manifestBytes).digest("hex");
    (manifestSubject as { digest: { sha256: string } }).digest.sha256 = digest;
    (unprotectedStatement.predicate.manifest as { sha256: string }).sha256 = digest;
    expect(await verify({ signed: unprotectedStatement, subject: unprotected })).toMatchObject({
      code: "MANIFEST_UNPROTECTED",
    });
    // A sealed asset left out of what was authorized.
    const incomplete = statement(release());
    incomplete.predicate.assets = (incomplete.predicate.assets as { name: string }[]).filter(
      (asset) => asset.name !== "SHA256SUMS",
    );
    incomplete.subject = (incomplete.subject as { name: string }[]).filter(
      (entry) => entry.name !== "SHA256SUMS",
    );
    expect(await verify({ signed: incomplete })).toMatchObject({
      code: "AUTHORIZATION_MISMATCH",
      problems: ["the authorization does not cover the sealed asset SHA256SUMS"],
    });
    // The release asked for is not the one the manifest describes.
    expect(await verify({ version: "0.2.12" })).toMatchObject({ code: "MANIFEST_MISMATCH" });
  });

  it("refuses build provenance from the same workflow, and an authorization that disagrees", async () => {
    const provenance = statement(release());
    provenance.predicateType = "https://slsa.dev/provenance/v1";
    expect(await verify({ signed: provenance })).toMatchObject({ code: "AUTHORIZATION_REFUSED" });
    const reclassified = statement(release());
    reclassified.predicate.prerelease = true;
    expect(await verify({ signed: reclassified })).toMatchObject({
      code: "AUTHORIZATION_MISMATCH",
      problems: ["the authorization classifies the release otherwise than its manifest"],
    });
    const failed = statement(release());
    failed.predicate.verification = [
      { check: "published-bytes", result: "pass" },
      { check: "npm-provenance", result: "fail" },
      { check: "npm-audit-signatures", result: "pass" },
    ];
    expect(await verify({ signed: failed })).toMatchObject({
      code: "AUTHORIZATION_MISMATCH",
      problems: ["verify's npm-provenance check did not pass"],
    });
  });

  it("requires exactly Ekklesia's nine packages, each once, signed or not", async () => {
    // Each is signed by the release workflow over its own manifest, as a compromised or mistaken
    // run would sign it, with the predicate recording exactly that manifest's packages.
    const signedOver = (subject: Release) => {
      const signed = resealed(statement(release()), subject);
      signed.predicate.packages = (subject.manifest as { packages: object[] }).packages.map(
        (entry, index) => ({
          ...entry,
          provenance: { bundleSha256: "a".repeat(64), transparencyLogIndex: `${700 + index}` },
        }),
      );
      return signed;
    };
    const exactly = `the release manifest does not name exactly ${REPOSITORY}'s 9 packages, each once`;
    const incomplete = release((manifest) => {
      manifest.packages = (manifest.packages as unknown[]).slice(0, 8);
    });
    expect(await verify({ signed: signedOver(incomplete), subject: incomplete })).toMatchObject({
      code: "AUTHORIZATION_MISMATCH",
      problems: [exactly],
    });
    const foreign = release((manifest) => {
      const packages = manifest.packages as { name: string }[];
      manifest.packages = [...packages.slice(0, 8), { ...packages[8], name: "@someone/contracts" }];
    });
    expect(await verify({ signed: signedOver(foreign), subject: foreign })).toMatchObject({
      code: "AUTHORIZATION_MISMATCH",
      problems: [exactly],
    });
    // A package named twice is no train at all.
    const duplicate = release((manifest) => {
      const packages = manifest.packages as unknown[];
      manifest.packages = [...packages, packages[0]];
    });
    expect(await verify({ signed: signedOver(duplicate), subject: duplicate })).toMatchObject({
      code: "MANIFEST_MALFORMED",
      problems: ["its packages are not each named once with this version and a sha512"],
    });
  });

  it("verifies a first-party module's release by its own repository's identity and checks", async () => {
    const module = moduleRelease();
    const pair = module.sealed.map((file) => file.name);
    const modules = {
      repository: MODULE_REPOSITORY,
      run: AUTHORIZING_MODULE_RUN,
      use: pair,
      version: MODULE_VERSION,
    };
    expect(await verify({ ...modules, subject: module })).toMatchObject({
      verified: {
        assets: digests(module.sealed),
        repository: MODULE_REPOSITORY,
        version: MODULE_VERSION,
      },
    });
    // Signage's workflow never publishes an npm package, whatever it signed.
    const publishing = moduleRelease((manifest) => {
      manifest.packages = [
        { ...(release().manifest as { packages: object[] }).packages[0], version: MODULE_VERSION },
      ];
    });
    const signed = resealed(statement(module), publishing);
    signed.predicate.packages = [
      {
        ...(publishing.manifest as { packages: object[] }).packages[0],
        provenance: { bundleSha256: "a".repeat(64), transparencyLogIndex: "1" },
      },
    ];
    expect(await verify({ ...modules, signed, subject: publishing })).toMatchObject({
      code: "AUTHORIZATION_MISMATCH",
      problems: [
        `the release manifest names npm packages, which ${MODULE_REPOSITORY} never publishes`,
      ],
    });
    // Core's checks are not the module's own.
    const coreChecks = statement(module);
    coreChecks.predicate.verification = statement(release()).predicate.verification;
    expect(await verify({ ...modules, signed: coreChecks, subject: module })).toMatchObject({
      code: "AUTHORIZATION_MISMATCH",
    });
    // Ekklesia's workflow never authorizes a module's release.
    expect(await verify({ ...modules, run: AUTHORIZING_RUN, subject: module })).toMatchObject({
      code: "AUTHORIZATION_REFUSED",
    });
  });

  it("refuses a verifier archive that does not match its pin", async () => {
    const other = path.join(work, "other-gh.tar.gz");
    const bytes = await readFile(archive);
    bytes[bytes.length - 1] = ((bytes[bytes.length - 1] as number) + 1) % 256;
    await writeFile(other, bytes);
    const directory = path.join(work, "unpack");
    await mkdir(directory);
    await expect(harness.unpackVerifier(other, directory)).rejects.toMatchObject({
      code: "VERIFIER_MISMATCH",
    });
  });
});

describe("the shipped verifier", () => {
  it("trusts only Sigstore's public-good root, kept with the installation", async () => {
    // The same bundle the harness accepts is refused: no option gave the shipped verifier the test
    // root. With Sigstore's TUF repository reachable, its state is renewed into the trust state.
    const directory = path.join(work, "shipped");
    await mkdir(directory);
    const outcome = await verify({ verifier: shipped });
    if (process.env.CI === "true") {
      expect(outcome).toMatchObject({ code: "AUTHORIZATION_REFUSED" });
      const state = path.join(
        work,
        `release-${releases}`,
        "trust-state",
        "gh",
        ".sigstore",
        "root",
        "tuf-repo-cdn.sigstore.dev",
        "root.json",
      );
      expect((await stat(state)).isFile()).toBe(true);
    } else {
      // Without the network, the trust root cannot be renewed, and that refuses too.
      expect(["AUTHORIZATION_REFUSED", "TRUST_ROOT_UNAVAILABLE"]).toContain(
        (outcome as { code?: string }).code,
      );
    }
  });

  it("reaches Sigstore's trust root from the image the installer runs it in", async () => {
    // As the installer runs it (release_helper), in an image that holds no certificate authority of the
    // system's. The bundle is the test instance's, so what refuses it has to be its signature.
    const directory = path.join(work, "installer");
    await mkdir(directory);
    const subject = release();
    await writeFile(path.join(directory, MANIFEST_NAME), subject.manifestBytes);
    await writeFile(
      path.join(directory, "bundle.sigstore.json"),
      JSON.stringify(sigstore.signStatement(statement(subject), AUTHORIZING_RUN)),
    );
    await copyFile(archive, path.join(directory, "gh.tar.gz"));
    const checkout = fileURLToPath(new URL("..", import.meta.url));
    const installer = await readFile(path.join(checkout, "deploy", "ekklesia-install"), "utf8");
    const lines = installer.trimEnd().split("\n");
    expect(lines.pop()).toBe('main "$@"');
    await writeFile(path.join(directory, "functions.sh"), `${lines.join("\n")}\n`);
    const ran = spawnSync(
      "bash",
      [
        "-c",
        `source "$1/functions.sh"
        exec {operator_input}</dev/null
        checkout="$2" scripts_directory="$2/deploy/scripts"
        release_helper -v "$1:/run/release/given:ro" --tmpfs /run/release/trust:uid=65534,gid=65534,mode=700 -- \
          verify --verifier /run/release/given/gh.tar.gz --trust-state /run/release/trust \
          --repository "$3" --version "$4" --manifest "/run/release/given/$5" \
          --bundle /run/release/given/bundle.sigstore.json`,
        "bash",
        directory,
        path.resolve(checkout),
        REPOSITORY,
        VERSION,
        MANIFEST_NAME,
      ],
      { encoding: "utf8" },
    );
    const said = ran.stderr.trim().split("\n").at(-1);
    if (process.env.CI === "true") {
      expect(said, ran.stderr).toBe("release-authorization: AUTHORIZATION_REFUSED");
    } else {
      expect(said, ran.stderr).toMatch(
        /^release-authorization: (AUTHORIZATION_REFUSED|TRUST_ROOT_UNAVAILABLE)$/u,
      );
    }
  });

  it("prints only the verified facts, or a code and reasons, and never a path", async () => {
    const directory = path.join(work, "command-line");
    await mkdir(directory);
    const subject = release();
    await writeFile(path.join(directory, MANIFEST_NAME), subject.manifestBytes);
    const bundle = path.join(directory, "bundle.sigstore.json");
    await writeFile(
      bundle,
      JSON.stringify(sigstore.signStatement(statement(subject), AUTHORIZING_RUN)),
    );
    const command = (bundlePath: string) =>
      spawnSync(
        process.execPath,
        [
          path.join(work, "harness", "release-authorization.mjs"),
          "verify",
          "--verifier",
          archive,
          "--trust-state",
          path.join(directory, "trust-state"),
          "--repository",
          REPOSITORY,
          "--version",
          VERSION,
          "--manifest",
          path.join(directory, MANIFEST_NAME),
          "--bundle",
          bundlePath,
        ],
        { encoding: "utf8" },
      );
    const good = command(bundle);
    expect(good.status).toBe(0);
    expect(good.stdout.trim().split("\n")).toEqual([
      "authorization=verified",
      `repository=${REPOSITORY}`,
      `version=${VERSION}`,
      `tag=v${VERSION}`,
      `commit=${COMMIT}`,
      `base=${BASE}`,
      "prerelease=false",
      `manifest-sha256=${digests([{ bytes: subject.manifestBytes, name: MANIFEST_NAME }])[0]?.sha256}`,
      "update=stated",
      "update-from=0.2.9",
      "update-from=0.2.10",
      "update-attended=A sentence.",
      "update-opens=postgres",
      `run=${RUN.id}/${RUN.attempt}`,
    ]);
    const refused = command(path.join(directory, "missing.sigstore.json"));
    expect(refused.status).toBe(1);
    expect(refused.stdout).toBe("");
    expect(refused.stderr).toBe("release-authorization: BUNDLE_MISSING\n");
    expect(refused.stderr).not.toContain(work);
  });
});
