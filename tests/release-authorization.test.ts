import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  ASSET_HOSTS,
  assetRedirect,
  GitHubReleaseError,
  parseRepository,
  releaseApiUrl,
  releaseDownloadUrl,
  validateRelease,
} from "../deploy/scripts/github-release.mjs";
import {
  AUTHORIZATION_PREDICATE_TYPE,
  AuthorizationError,
  authorizationStatement,
  expectedCertificate,
  fetchRelease,
  parseCommandLine,
  parseReleaseArguments,
  parseReleaseManifest,
  parseUpdateFacts,
  parseVerifyArguments,
  releasePrecedes,
  SIGNERS,
  signerOf,
  statementProblems,
  VERIFIER,
  verifiedProblems,
  verifierArchive,
  verifierArguments,
  verifierEnvironment,
} from "../deploy/scripts/release-authorization.mjs";
import { PUBLIC_PACKAGES } from "../scripts/package-release.ts";
import {
  BASE,
  COMMIT,
  digests,
  MANIFEST_NAME,
  MODULE_REPOSITORY,
  moduleRelease,
  REPOSITORY,
  RUN,
  release,
  resealed,
  statement,
  VERSION,
  verifiedOutput,
} from "./release-authorization-fixture.ts";

/**
 * The release authorization (ADR 0108 §18, §19 requirement 4) and what its verifier requires once
 * the pinned `gh` has verified the signature: judged here on the result gh reports.
 * `tests/release-authorization.integration.ts` runs the real pinned gh against bundles signed by a
 * test Sigstore instance.
 */

const subject = release();
const expected = (changes: Partial<Parameters<typeof verifiedProblems>[1]> = {}) => ({
  assets: [],
  manifest: parseReleaseManifest(subject.manifestBytes),
  manifestName: MANIFEST_NAME,
  manifestSha256: digests([{ bytes: subject.manifestBytes, name: MANIFEST_NAME }])[0]
    ?.sha256 as string,
  repository: REPOSITORY,
  ...changes,
});

function code(action: () => unknown): string | undefined {
  try {
    action();
  } catch (error) {
    return error instanceof AuthorizationError || error instanceof GitHubReleaseError
      ? error.code
      : "OTHER";
  }
  return undefined;
}

/** A copy of the good statement, changed. */
function changed(
  change: (statement: Record<string, unknown> & { predicate: Record<string, unknown> }) => void,
) {
  const copy = structuredClone(statement(subject));
  change(copy);
  return copy;
}

describe("the release authorization statement", () => {
  it("covers the manifest and every other asset, and binds the composition and verify's results", () => {
    const signed = statement(subject);
    expect(signed.predicateType).toBe(AUTHORIZATION_PREDICATE_TYPE);
    const subjects = signed.subject as { name: string }[];
    expect(subjects.map((entry) => entry.name)).toEqual([
      MANIFEST_NAME,
      ...[...subject.sealed, ...subject.evidence].map((file) => file.name).sort(),
    ]);
    expect(signed.predicate).toMatchObject({
      base: BASE,
      commit: COMMIT,
      prerelease: false,
      releaseAuthorization: 1,
      repository: REPOSITORY,
      run: RUN,
      tag: `v${VERSION}`,
      version: VERSION,
    });
    expect(statementProblems(signed, expected())).toEqual([]);
  });

  it("refuses to sign evidence that disagrees with the manifest", () => {
    const manifest = subject.manifest as { packages: { name: string; integrity: string }[] };
    const options = {
      assets: digests([...subject.sealed, ...subject.evidence]),
      manifestBytes: subject.manifestBytes,
      manifestName: MANIFEST_NAME,
      packages: manifest.packages.map((entry) => ({
        ...entry,
        provenance: { bundleSha256: "a".repeat(64), transparencyLogIndex: "1" },
        version: VERSION,
      })),
      run: RUN,
      verification: [{ check: "published-bytes", result: "pass" }],
    };
    // A required verify result is missing; a sealed asset is not covered; a package is missing.
    expect(code(() => authorizationStatement(options))).toBe("AUTHORIZATION_INCONSISTENT");
    expect(
      code(() =>
        authorizationStatement({
          ...options,
          assets: digests(subject.evidence),
          verification: statement(subject).predicate.verification as never,
        }),
      ),
    ).toBe("AUTHORIZATION_INCONSISTENT");
    expect(
      code(() =>
        authorizationStatement({
          ...options,
          packages: options.packages.slice(1),
          verification: statement(subject).predicate.verification as never,
        }),
      ),
    ).toBe("AUTHORIZATION_INCONSISTENT");
    // Another repository's release is never authorized with these identities.
    const foreign = release((manifest) => {
      manifest.repository = "Someone/Ekklesia";
    });
    expect(
      code(() =>
        authorizationStatement({
          ...options,
          manifestBytes: foreign.manifestBytes,
          verification: statement(subject).predicate.verification as never,
        }),
      ),
    ).toBe("REPOSITORY_NOT_TRUSTED");
  });
});

describe("the release manifest", () => {
  it("is refused without main's protection record, or with any field it relies on missing", () => {
    for (const change of [
      (manifest: Record<string, unknown>) => {
        delete manifest.main;
      },
      (manifest: Record<string, unknown>) => {
        manifest.main = { ci: null, rules: [{ type: "pull_request" }] };
      },
      (manifest: Record<string, unknown>) => {
        manifest.main = { ci: {}, rules: [] };
      },
    ]) {
      expect(code(() => parseReleaseManifest(release(change).manifestBytes))).toBe(
        "MANIFEST_UNPROTECTED",
      );
    }
    for (const change of [
      (manifest: Record<string, unknown>) => {
        manifest.releaseManifest = 2;
      },
      (manifest: Record<string, unknown>) => {
        manifest.tag = "v9.9.9";
      },
      (manifest: Record<string, unknown>) => {
        manifest.base = "main";
      },
      (manifest: Record<string, unknown>) => {
        manifest.prerelease = "no";
      },
      (manifest: Record<string, unknown>) => {
        manifest.assets = [
          { name: "a", sha256: "a".repeat(64) },
          { name: "a", sha256: "b".repeat(64) },
        ];
      },
      (manifest: Record<string, unknown>) => {
        manifest.packages = [{ integrity: "sha512-x", name: "@ekklesia/ui", version: VERSION }];
      },
      // A package named twice, and one with no scoped npm name.
      (manifest: Record<string, unknown>) => {
        const packages = manifest.packages as unknown[];
        manifest.packages = [...packages, packages[0]];
      },
      (manifest: Record<string, unknown>) => {
        const packages = manifest.packages as { name: string }[];
        manifest.packages = [{ ...packages[0], name: "../ui" }, ...packages.slice(1)];
      },
    ]) {
      expect(code(() => parseReleaseManifest(release(change).manifestBytes))).toBe(
        "MANIFEST_MALFORMED",
      );
    }
    expect(code(() => parseReleaseManifest(Buffer.from("not json")))).toBe("MANIFEST_MALFORMED");
  });
});

describe("what a release states about being updated to (ADR 0152 §14)", () => {
  const facts = { attended: [], from: ["0.2.10"], previousImagesOpen: ["object-storage"] };
  const stated = (update: unknown) =>
    parseReleaseManifest(
      release((manifest) => {
        manifest.version = VERSION;
        manifest.update = update;
      }).manifestBytes,
    ).update;

  it("reads it from the release manifest, every part of it", () => {
    expect(VERSION).toBe("0.2.11");
    expect(stated(facts)).toEqual(facts);
    expect(stated({ attended: [], from: [], previousImagesOpen: [] })).toEqual({
      attended: [],
      from: [],
      previousImagesOpen: [],
    });
    expect(
      stated({
        attended: ["PostgreSQL 19 can't open what 18 wrote.", "Free 20 GB first (see the guide)."],
        from: ["0.1.9", "0.2.9", "0.2.11-rc.1"],
        previousImagesOpen: ["postgres", "object-storage"],
      }),
    ).toBeDefined();
  });

  it("takes anything else for a release that states nothing, and still reads its manifest", () => {
    for (const update of [
      undefined,
      null,
      "yes",
      [],
      {},
      { ...facts, attended: undefined },
      { ...facts, more: true },
      // The version itself, a later one, and no version.
      { ...facts, from: [VERSION] },
      { ...facts, from: ["0.2.12"] },
      { ...facts, from: ["0.3.0-rc.1"] },
      { ...facts, from: ["0.2"] },
      // A version in a spelling that could be a second name of another.
      { ...facts, from: ["0.2.11-rc.01"] },
      { ...facts, from: ["0.2.11-rc..1"] },
      { ...facts, from: ["0.02.10"] },
      { ...facts, from: ["0.2.10", "0.2.10"] },
      { ...facts, from: "0.2.10" },
      { ...facts, previousImagesOpen: ["api"] },
      // Nothing a page or a terminal would take for more than a sentence.
      { ...facts, attended: ["Line one.\nLine two."] },
      { ...facts, attended: ["<b>Bold.</b>"] },
      { ...facts, attended: ["No full stop"] },
      { ...facts, attended: [`${"A".repeat(200)}.`] },
    ]) {
      expect(stated(update), JSON.stringify(update)).toBeUndefined();
    }
  });

  /** Each comes before the next: Semantic Versioning 2.0.0 §11's own example, and what it doesn't show. */
  const ORDER = [
    "0.2.9",
    "0.2.10-development",
    "0.2.10",
    "0.2.11-1",
    "0.2.11-2",
    "0.2.11-10",
    "0.2.11-99999999999999999999",
    "0.2.11-100000000000000000000",
    "0.2.11-Beta",
    "0.2.11-alpha",
    "0.2.11-alpha.1",
    "0.2.11-alpha.beta",
    "0.2.11-beta",
    "0.2.11-beta.2",
    "0.2.11-beta.11",
    "0.2.11-rc.1",
    "0.2.11-rc.1.1",
    "0.2.11",
    "0.2.12-rc.1",
    "0.10.0",
    "1.0.0",
  ];

  it("counts only what comes before it as earlier, two test versions of one release too, and never both ways", () => {
    for (const [at, earlier] of ORDER.entries()) {
      for (const [index, later] of ORDER.entries()) {
        const what = `${earlier} before ${later}`;
        expect(releasePrecedes(earlier, later), what).toBe(at < index);
        expect(parseUpdateFacts({ ...facts, from: [earlier] }, later) !== undefined, what).toBe(
          at < index,
        );
      }
    }
    // Which of these comes first can't be said, so neither does.
    for (const [one, other] of [
      ["0.2.11-rc.1", "0.2.11-rc.01"],
      ["0.2.11-rc.1", "0.2.11-rc.1+build"],
      ["0.2.11-rc", "0.2.11-rc."],
      ["0.2.11", "0.2.011"],
    ] as const) {
      expect([releasePrecedes(one, other), releasePrecedes(other, one)]).toEqual([false, false]);
    }
  });

  it("follows the very order the installer does", async () => {
    const installer = fileURLToPath(new URL("../deploy/ekklesia-install", import.meta.url));
    const pairs = ORDER.flatMap((one) => ORDER.map((other) => `${one} ${other}`));
    const { stdout } = await promisify(execFile)("bash", [
      "-c",
      `export LC_ALL=C; eval "$(sed -n '/^version_order() {/,/^}/p' "$0")"; while read -r a b; do version_order "$a" "$b"; done <<<"$1"`,
      installer,
      pairs.join("\n"),
    ]);
    expect(stdout.trim().split("\n")).toEqual(
      pairs.map((pair) => {
        const [one, other] = pair.split(" ") as [string, string];
        return releasePrecedes(one, other) ? "-1" : releasePrecedes(other, one) ? "1" : "0";
      }),
    );
  });

  it("is what this repository's own file states", async () => {
    const own = JSON.parse(
      await readFile(new URL("../deploy/dashboard-update.json", import.meta.url), "utf8"),
    );
    const { version } = JSON.parse(
      await readFile(new URL("../package.json", import.meta.url), "utf8"),
    );
    expect(parseUpdateFacts(own, version)).toEqual(own);
  });
});

/** The certificate of `repository`'s own release workflow run. */
const certificateOf = (repository: string) => ({
  ...expectedCertificate(repository, BASE),
  runInvocationURI: `https://github.com/${repository}/actions/runs/${RUN.id}/attempts/${RUN.attempt}`,
});

describe("what a release publishes", () => {
  /** gh's result for `signed` over `changedSubject`, judged against `changedSubject`'s manifest. */
  const judged = (changedSubject: ReturnType<typeof release>, repository = REPOSITORY) => {
    const signed = resealed(
      statement(repository === REPOSITORY ? subject : moduleRelease()),
      changedSubject,
    );
    const manifest = changedSubject.manifest as { packages: { name: string }[] };
    // The predicate records exactly the manifest's packages, so only the train is wrong.
    signed.predicate.packages = manifest.packages.map((entry, index) => ({
      ...entry,
      provenance: { bundleSha256: "a".repeat(64), transparencyLogIndex: `${index}` },
    }));
    return verifiedProblems(
      verifiedOutput(signed, repository === REPOSITORY ? {} : certificateOf(repository)),
      {
        assets: [],
        manifest: parseReleaseManifest(changedSubject.manifestBytes),
        manifestName: MANIFEST_NAME,
        manifestSha256: digests([{ bytes: changedSubject.manifestBytes, name: MANIFEST_NAME }])[0]
          ?.sha256 as string,
        repository,
      },
    ).problems;
  };
  const exactly = `the release manifest does not name exactly ${REPOSITORY}'s 9 packages, each once`;

  it("is Ekklesia's whole public train, the one scripts/package-release.ts builds", () => {
    expect([...SIGNERS[REPOSITORY].packages].sort()).toEqual(
      PUBLIC_PACKAGES.map((entry) => entry.name).sort(),
    );
    expect(SIGNERS[REPOSITORY].packages).toHaveLength(9);
    expect(judged(subject)).toEqual([]);
  });

  it("refuses a Core release that leaves a package out, or names one of someone else's", () => {
    const incomplete = release((manifest) => {
      manifest.packages = (manifest.packages as unknown[]).slice(1);
    });
    expect(judged(incomplete)).toEqual([exactly]);
    const foreign = release((manifest) => {
      const packages = manifest.packages as { name: string }[];
      manifest.packages = [{ ...packages[0], name: "@someone/module-sdk" }, ...packages.slice(1)];
    });
    expect(judged(foreign)).toEqual([exactly]);
    const extra = release((manifest) => {
      const packages = manifest.packages as { name: string }[];
      manifest.packages = [...packages, { ...packages[0], name: "@ekklesia/extra" }];
    });
    expect(judged(extra)).toEqual([exactly]);
    // authorize itself refuses to sign one.
    expect(code(() => statement(incomplete))).toBe("AUTHORIZATION_INCONSISTENT");
  });

  it("is nothing for a first-party module, which records its own repository's checks", () => {
    const module = moduleRelease();
    expect(SIGNERS[MODULE_REPOSITORY].packages).toEqual([]);
    expect(judged(module, MODULE_REPOSITORY)).toEqual([]);
    const publishing = moduleRelease((manifest) => {
      manifest.packages = [
        {
          integrity: (subject.manifest as { packages: { integrity: string }[] }).packages[0]
            ?.integrity,
          name: "@ekklesia/signage",
          version: "0.4.0",
        },
      ];
    });
    expect(judged(publishing, MODULE_REPOSITORY)).toEqual([
      `the release manifest names npm packages, which ${MODULE_REPOSITORY} never publishes`,
    ]);
    expect(code(() => statement(publishing))).toBe("AUTHORIZATION_INCONSISTENT");
    // Core's checks are not Signage's: each repository's own must be recorded.
    const signed = statement(module);
    signed.predicate.verification = [
      { check: "published-bytes", result: "pass" },
      { check: "npm-provenance", result: "pass" },
      { check: "npm-audit-signatures", result: "pass" },
    ];
    expect(
      verifiedProblems(verifiedOutput(signed, certificateOf(MODULE_REPOSITORY)), {
        assets: [],
        manifest: parseReleaseManifest(module.manifestBytes),
        manifestName: MANIFEST_NAME,
        manifestSha256: digests([{ bytes: module.manifestBytes, name: MANIFEST_NAME }])[0]
          ?.sha256 as string,
        repository: MODULE_REPOSITORY,
      }).problems,
    ).toEqual([
      "verify's release-commit check is not recorded",
      "verify's module-package check is not recorded",
      "verify's integration check is not recorded",
      "verify's corresponding-source check is not recorded",
    ]);
  });

  it("authorizes nothing for a signer whose packages or checks are not defined", () => {
    const pinned = { ownerId: "364608089", repositoryId: "1" };
    expect(code(() => signerOf("Someone/Module", { "Someone/Module": { ...pinned } }))).toBe(
      "REPOSITORY_NOT_TRUSTED",
    );
    expect(
      code(() =>
        signerOf("Someone/Module", { "Someone/Module": { ...pinned, checks: [], packages: [] } }),
      ),
    ).toBe("REPOSITORY_NOT_TRUSTED");
    expect(
      code(() => signerOf("Someone/Module", { "Someone/Module": { ...pinned, checks: ["a"] } })),
    ).toBe("REPOSITORY_NOT_TRUSTED");
    for (const repository of Object.keys(SIGNERS)) {
      expect(signerOf(repository).checks.length, repository).toBeGreaterThan(0);
    }
  });
});

describe("what the verifier requires of gh's verified result", () => {
  it("accepts the release workflow's authorization and names the run that signed it", () => {
    expect(verifiedProblems(verifiedOutput(statement(subject)), expected())).toEqual({
      problems: [],
      run: RUN,
    });
  });

  it("requires every identity field from the certificate, the public-good authority and a log time", () => {
    const certificate = expectedCertificate(REPOSITORY, BASE);
    expect(certificate).toMatchObject({
      buildSignerURI: `https://github.com/${REPOSITORY}/.github/workflows/release.yml@refs/heads/main`,
      buildTrigger: "workflow_dispatch",
      runnerEnvironment: "github-hosted",
      sourceRepositoryIdentifier: "1482789428",
      sourceRepositoryOwnerIdentifier: "364608089",
      sourceRepositoryRef: "refs/heads/main",
    });
    // Each field alone, changed: a re-created repository, a transferred one, another trigger, ...
    for (const field of Object.keys(certificate)) {
      const verdict = verifiedProblems(
        verifiedOutput(statement(subject), { [field]: `${certificate[field]}0` }),
        expected(),
      );
      expect(verdict.problems.length, field).toBeGreaterThan(0);
      expect(verdict.run, field).toBeUndefined();
    }
    for (const certificateIssuer of [
      "CN=GitHub Fulcio Intermediate l1,O=GitHub\\, Inc.",
      "CN=sigstore-intermediate,O=sigstore.dev,O=other",
    ]) {
      expect(
        verifiedProblems(verifiedOutput(statement(subject), { certificateIssuer }), expected())
          .problems,
      ).toContain("the certificate was not issued by Sigstore's public-good authority");
    }
    const noLogTime = verifiedOutput(statement(subject)) as {
      verificationResult: { verifiedTimestamps: unknown[] };
    }[];
    (noLogTime[0] as (typeof noLogTime)[0]).verificationResult.verifiedTimestamps = [
      { type: "TimestampAuthority" },
    ];
    expect(verifiedProblems(noLogTime, expected()).problems).toEqual([
      "the signature has no verified transparency log time",
    ]);
    expect(
      verifiedProblems(
        verifiedOutput(statement(subject), {
          runInvocationURI: "https://github.com/ZayinSoftware/Signage/actions/runs/1/attempts/1",
        }),
        expected(),
      ).problems,
    ).toEqual(["the signing certificate names no run of this repository"]);
    expect(
      verifiedProblems(
        verifiedOutput(
          changed((copy) => {
            copy.predicate.run = { attempt: "2", id: RUN.id };
          }),
        ),
        expected(),
      ).problems,
    ).toEqual(["the authorization names another run than the one that signed it"]);
    expect(verifiedProblems([], expected()).problems).toEqual([
      "the bundle does not hold exactly one verified attestation",
    ]);
    const two = [...verifiedOutput(statement(subject)), ...verifiedOutput(statement(subject))];
    expect(verifiedProblems(two, expected()).problems.length).toBe(1);
  });

  it("reads the predicate only as a statement that must agree with the verified manifest", () => {
    const problems = (signed: Record<string, unknown>, changes = {}) =>
      verifiedProblems(verifiedOutput(signed), expected(changes)).problems;
    expect(
      problems(
        changed((copy) => {
          copy.predicateType = "https://slsa.dev/provenance/v1";
        }),
      ),
    ).toEqual(["the attestation is not a release authorization"]);
    expect(
      problems(
        changed((copy) => {
          copy.predicate.prerelease = true;
        }),
      ),
    ).toEqual(["the authorization classifies the release otherwise than its manifest"]);
    // A sealed asset left out of the authorization: an incomplete composition.
    const incomplete = changed((copy) => {
      const left = (copy.predicate.assets as { name: string }[]).filter(
        (asset) => asset.name !== "SHA256SUMS",
      );
      copy.predicate.assets = left;
      copy.subject = (copy.subject as { name: string }[]).filter(
        (entry) => entry.name !== "SHA256SUMS",
      );
    });
    expect(problems(incomplete)).toEqual([
      "the authorization does not cover the sealed asset SHA256SUMS",
    ]);
    // A subject the predicate does not list, or one that differs from it.
    expect(
      problems(
        changed((copy) => {
          (copy.subject as unknown[]).push({ digest: { sha256: "c".repeat(64) }, name: "extra" });
        }),
      ),
    ).toEqual(["the statement's subjects are not the release manifest and its listed assets"]);
    // An asset the installer read that is not the one authorized.
    expect(
      problems(statement(subject), { assets: [{ name: "SHA256SUMS", sha256: "d".repeat(64) }] }),
    ).toEqual(["the authorization does not cover SHA256SUMS as it was read"]);
    expect(problems(statement(subject), { assets: digests(subject.evidence) })).toEqual([]);
    // Another manifest; a failed or missing verify result; packages without provenance.
    expect(problems(statement(subject), { manifestSha256: "e".repeat(64) })).toContain(
      "the authorization covers another release manifest",
    );
    expect(
      problems(
        changed((copy) => {
          (copy.predicate.verification as { result: string }[])[1] = {
            check: "npm-provenance",
            result: "fail",
          } as never;
        }),
      ),
    ).toEqual(["verify's npm-provenance check did not pass"]);
    expect(
      problems(
        changed((copy) => {
          copy.predicate.verification = (copy.predicate.verification as unknown[]).slice(1);
        }),
      ),
    ).toEqual(["verify's published-bytes check is not recorded"]);
    expect(
      problems(
        changed((copy) => {
          (copy.predicate.packages as { provenance: unknown }[])[0] = {
            ...(copy.predicate.packages as object[])[0],
            provenance: {},
          } as never;
        }),
      ),
    ).toEqual(["the authorization does not record each sealed package with its provenance"]);
    // A release of another version or commit than the manifest's.
    for (const field of ["version", "commit", "base", "tag"]) {
      expect(
        problems(
          changed((copy) => {
            copy.predicate[field] = `${copy.predicate[field]}0`;
          }),
        ).length,
        field,
      ).toBe(1);
    }
  });
});

describe("the pinned verifier", () => {
  it("is one GitHub CLI version, pinned by SHA-256 for each Linux platform", () => {
    expect(VERIFIER.version).toBe("2.105.0");
    expect(Object.keys(VERIFIER.archives).sort()).toEqual(["linux-amd64", "linux-arm64"]);
    for (const archive of Object.values(VERIFIER.archives)) {
      expect(archive.file).toMatch(/^gh_2\.105\.0_linux_(amd64|arm64)\.tar\.gz$/u);
      expect(archive.sha256).toMatch(/^[0-9a-f]{64}$/u);
    }
    expect(verifierArchive("linux", "x64")?.file).toBe("gh_2.105.0_linux_amd64.tar.gz");
    expect(verifierArchive("linux", "arm64")?.file).toBe("gh_2.105.0_linux_arm64.tar.gz");
    expect(verifierArchive("darwin", "arm64")).toBeUndefined();
  });

  it("runs gh with every policy flag, offline from GitHub, and with no other trust root", () => {
    expect(
      verifierArguments({
        base: BASE,
        bundlePath: "/r/bundle.json",
        manifestPath: "/r/manifest.json",
        repository: REPOSITORY,
      }),
    ).toEqual([
      "attestation",
      "verify",
      "/r/manifest.json",
      "--bundle",
      "/r/bundle.json",
      "--hostname",
      "github.com",
      "--repo",
      REPOSITORY,
      "--signer-workflow",
      `github.com/${REPOSITORY}/.github/workflows/release.yml@refs/heads/main`,
      "--cert-oidc-issuer",
      "https://token.actions.githubusercontent.com",
      "--source-ref",
      "refs/heads/main",
      "--source-digest",
      BASE,
      "--signer-digest",
      BASE,
      "--deny-self-hosted-runners",
      "--predicate-type",
      AUTHORIZATION_PREDICATE_TYPE,
      "--digest-alg",
      "sha256",
      "--format",
      "json",
    ]);
    expect(
      code(() =>
        verifierArguments({
          base: BASE,
          bundlePath: "b",
          manifestPath: "m",
          repository: "Someone/Ekklesia",
        }),
      ),
    ).toBe("REPOSITORY_NOT_TRUSTED");
    const environment = verifierEnvironment("/w/home", "/state/verifier");
    expect(environment.XDG_CACHE_HOME).toBe("/state/verifier");
    expect(environment.NO_PROXY).toBe("tuf-repo-cdn.sigstore.dev");
    expect(environment.HTTPS_PROXY).toBe("http://127.0.0.1:0");
    // Its own list of public authorities, never one that a caller or the system names.
    expect(environment.SSL_CERT_FILE).toBe("/w/home/certificate-authorities.pem");
    expect(Object.keys(environment).filter((key) => /TOKEN|AUTH|SSL|CERT/u.test(key))).toEqual([
      "SSL_CERT_FILE",
    ]);
  });

  it("names no other trust root, credential or identity anywhere in its source", async () => {
    for (const file of ["release-authorization.mjs", "github-release.mjs"]) {
      const source = await readFile(new URL(`../deploy/scripts/${file}`, import.meta.url), "utf8");
      expect(source, file).not.toMatch(
        /custom-trusted-root|no-public-good|cert-identity-regex|GH_TOKEN|GITHUB_TOKEN/iu,
      );
      // The only request headers anything here sends.
      for (const headers of source.matchAll(/headers:\s*\{([^}]*)\}/gu)) {
        expect(
          [...(headers[1] as string).matchAll(/"?([a-z-]+)"?:/gu)].map((key) => key[1]),
          file,
        ).toEqual(["accept", "user-agent"]);
      }
    }
    for (const argv of [
      [],
      ["--repository", REPOSITORY],
      [
        "--verifier",
        "gh.tgz",
        "--trust-state",
        "t",
        "--repository",
        REPOSITORY,
        "--version",
        VERSION,
        "--manifest",
        "m",
        "--bundle",
        "b",
        "--custom-trusted-root",
        "root.jsonl",
      ],
      [
        "--verifier",
        "gh.tgz",
        "--verifier",
        "other.tgz",
        "--trust-state",
        "t",
        "--repository",
        REPOSITORY,
        "--version",
        VERSION,
        "--manifest",
        "m",
        "--bundle",
        "b",
      ],
    ]) {
      expect(
        code(() => parseVerifyArguments(argv)),
        argv.join(" "),
      ).toBe("USAGE");
    }
    expect(
      parseVerifyArguments([
        "--verifier",
        "gh.tgz",
        "--trust-state",
        "t",
        "--repository",
        REPOSITORY,
        "--version",
        VERSION,
        "--manifest",
        "m",
        "--bundle",
        "b",
        "--asset",
        "x",
        "--asset",
        "y",
      ]),
    ).toMatchObject({ assets: ["x", "y"], bundlePath: "b", manifestPath: "m" });
  });

  it("runs only the commands it names: acquire into one archive file, ensure in a directory, verify and release", () => {
    // The release workflow runs `acquire <archive>` and verifies with that file; an installer runs
    // `ensure <directory>`. Neither form is ever read as the other.
    expect(parseCommandLine(["acquire", "gh.tgz"])).toEqual({
      archive: "gh.tgz",
      command: "acquire",
    });
    expect(parseCommandLine(["ensure", "verifier"])).toEqual({
      ca: undefined,
      command: "ensure",
      directory: "verifier",
    });
    expect(parseCommandLine(["ensure", "verifier", "ca.pem"])).toEqual({
      ca: "ca.pem",
      command: "ensure",
      directory: "verifier",
    });
    for (const argv of [
      [],
      ["acquire"],
      ["acquire", "gh.tgz", "ca.pem"],
      ["ensure"],
      ["ensure", "verifier", "ca.pem", "more"],
      ["fetch", "gh.tgz"],
      ["verify", "--verifier", "gh.tgz"],
      ["release", "--verifier", "gh.tgz"],
    ]) {
      expect(
        code(() => parseCommandLine(argv)),
        argv.join(" "),
      ).toBe("USAGE");
    }
    const common = ["--verifier", "gh.tgz", "--trust-state", "t", "--repository", REPOSITORY];
    expect(
      parseCommandLine([
        "verify",
        ...common,
        "--version",
        VERSION,
        "--manifest",
        "m",
        "--bundle",
        "b",
      ]),
    ).toMatchObject({ command: "verify", options: { verifierArchive: "gh.tgz" } });
    expect(
      parseCommandLine(["release", ...common, "--version", VERSION, "--out", "o"]),
    ).toMatchObject({ command: "release", options: { out: "o", verifierArchive: "gh.tgz" } });
  });

  it("trusts Ekklesia and exactly the first-party modules, each pinned by its numeric IDs", async () => {
    const listed = (
      await readFile(new URL("../.github/first-party-modules.txt", import.meta.url), "utf8")
    )
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"));
    expect(Object.keys(SIGNERS).sort()).toEqual([REPOSITORY, ...listed].sort());
    for (const signer of Object.values(SIGNERS)) {
      expect(signer.repositoryId).toMatch(/^[1-9][0-9]*$/u);
      expect(signer.ownerId).toBe("364608089");
    }
    const ids = Object.values(SIGNERS).map((signer) => signer.repositoryId);
    expect(new Set(ids).size).toBe(ids.length);
    for (const repository of listed) {
      expect(SIGNERS[repository as keyof typeof SIGNERS], repository).toMatchObject({
        checks: [
          "release-commit",
          "module-package",
          "integration",
          "corresponding-source",
          "published-bytes",
        ],
        packages: [],
      });
    }
  });
});

describe("GitHub's release origins", () => {
  it("downloads only from a repository's release download path, and follows only GitHub's redirect", () => {
    expect(releaseDownloadUrl("cli/cli", "v2.105.0", "gh_2.105.0_linux_amd64.tar.gz")).toBe(
      "https://github.com/cli/cli/releases/download/v2.105.0/gh_2.105.0_linux_amd64.tar.gz",
    );
    for (const repository of [
      "https://github.com/cli/cli",
      "cli",
      "cli/cli/x",
      "../cli",
      "cli/..",
    ]) {
      expect(
        code(() => parseRepository(repository)),
        repository,
      ).toBe("REPOSITORY_INVALID");
    }
    expect(code(() => releaseDownloadUrl("cli/cli", "main", "f"))).toBe("TAG_INVALID");
    expect(code(() => releaseDownloadUrl("cli/cli", "v1.0.0", "../f"))).toBe("FILE_INVALID");
    const from = "https://github.com/cli/cli/releases/download/v2.105.0/gh.tar.gz";
    for (const host of ASSET_HOSTS) {
      expect(assetRedirect(`https://${host}/production/1?sig=x`, from).hostname).toBe(host);
    }
    for (const location of [
      "http://release-assets.githubusercontent.com/x",
      "https://release-assets.githubusercontent.com:8443/x",
      "https://user@objects.githubusercontent.com/x",
      "https://example.org/x",
      "/cli/cli/releases/download/v2.105.0/other",
      "https://github.com.evil.example/x",
    ]) {
      expect(
        code(() => assetRedirect(location, from)),
        location,
      ).toBe("REDIRECT_REFUSED");
    }
  });
});

describe("a release as GitHub's REST API describes it (ADR 0108 §11)", () => {
  const digest = "a".repeat(64);
  const asset = (name: string, changes: Record<string, unknown> = {}) => ({
    digest: `sha256:${digest}`,
    name,
    size: 10,
    state: "uploaded",
    ...changes,
  });
  const body = (changes: Record<string, unknown> = {}) =>
    JSON.stringify({
      assets: [asset("manifest.json"), asset("bundle.json"), asset("other.tgz")],
      draft: false,
      immutable: true,
      prerelease: false,
      tag_name: "v1.0.0",
      ...changes,
    });
  const wanted = [
    { limit: 100, name: "manifest.json" },
    { limit: 100, name: "bundle.json" },
  ];
  const refusal = (text: string) => {
    try {
      validateRelease(text, "v1.0.0", wanted);
    } catch (error) {
      return error instanceof GitHubReleaseError ? [error.code, error.asset] : ["OTHER"];
    }
    return undefined;
  };

  it("is read from the release's tag on api.github.com alone", () => {
    expect(releaseApiUrl("ZayinSoftware/Ekklesia", "v0.2.11")).toBe(
      "https://api.github.com/repos/ZayinSoftware/Ekklesia/releases/tags/v0.2.11",
    );
    expect(code(() => releaseApiUrl("ZayinSoftware/Ekklesia", "main"))).toBe("TAG_INVALID");
    expect(code(() => releaseApiUrl("https://github.com/ZayinSoftware/Ekklesia", "v1.0.0"))).toBe(
      "REPOSITORY_INVALID",
    );
  });

  it("lists each wanted asset once, uploaded, with GitHub's digest, from a published, immutable release", () => {
    expect([...validateRelease(body(), "v1.0.0", wanted)]).toEqual([
      ["manifest.json", { sha256: digest, size: 10 }],
      ["bundle.json", { sha256: digest, size: 10 }],
    ]);
    // GitHub's prerelease flag is editable after publication: the signed manifest classifies a release.
    expect(validateRelease(body({ prerelease: true }), "v1.0.0", wanted)).toEqual(
      validateRelease(body(), "v1.0.0", wanted),
    );
  });

  it("refuses a draft, a mutable release, and an asset missing, repeated, unfinished, undigested or too large", () => {
    const others = [asset("bundle.json"), asset("other.tgz")];
    const cases: [string, (string | undefined)[]][] = [
      ["not JSON", ["RELEASE_MALFORMED", undefined]],
      [body({ tag_name: "v1.0.1" }), ["RELEASE_MALFORMED", undefined]],
      [body({ assets: "none" }), ["RELEASE_MALFORMED", undefined]],
      [body({ draft: true }), ["RELEASE_IS_DRAFT", undefined]],
      [body({ immutable: false }), ["RELEASE_NOT_IMMUTABLE", undefined]],
      [body({ immutable: "true" }), ["RELEASE_NOT_IMMUTABLE", undefined]],
      [body({ assets: others }), ["ASSET_MISSING", "manifest.json"]],
      [
        body({ assets: [asset("manifest.json"), asset("manifest.json"), ...others] }),
        ["ASSET_DUPLICATED", "manifest.json"],
      ],
      [
        body({ assets: [asset("manifest.json", { state: "starter" }), ...others] }),
        ["ASSET_INCOMPLETE", "manifest.json"],
      ],
      [
        body({ assets: [asset("manifest.json", { digest: null }), ...others] }),
        ["ASSET_UNDIGESTED", "manifest.json"],
      ],
      [
        body({ assets: [asset("manifest.json", { digest: `sha512:${digest}` }), ...others] }),
        ["ASSET_UNDIGESTED", "manifest.json"],
      ],
      [
        body({ assets: [asset("manifest.json", { size: -1 }), ...others] }),
        ["RELEASE_MALFORMED", "manifest.json"],
      ],
      [
        body({ assets: [asset("manifest.json", { size: 101 }), ...others] }),
        ["TOO_LARGE", "manifest.json"],
      ],
    ];
    for (const [text, expected] of cases) expect(refusal(text), text).toEqual(expected);
  });
});

describe("a release read from GitHub and verified (`release`)", () => {
  const required = [
    "--verifier",
    "gh.tgz",
    "--trust-state",
    "t",
    "--repository",
    REPOSITORY,
    "--version",
    VERSION,
    "--out",
    "o",
  ];

  it("takes its options once each, a CA file at most once, and assets by name", () => {
    expect(parseReleaseArguments(required)).toEqual({
      assets: [],
      out: "o",
      repository: REPOSITORY,
      trustState: "t",
      verifierArchive: "gh.tgz",
      version: VERSION,
    });
    expect(
      parseReleaseArguments([
        ...required,
        "--ca",
        "ca.pem",
        "--asset",
        "a.tgz",
        "--asset",
        "b.tgz",
      ]),
    ).toMatchObject({ assets: ["a.tgz", "b.tgz"], ca: "ca.pem" });
    for (const argv of [
      required.slice(0, -2),
      [...required, "--ca", "a", "--ca", "b"],
      [...required, "--manifest", "m"],
      [...required, "--custom-trusted-root", "root.jsonl"],
      [...required, "--asset"],
    ]) {
      expect(
        code(() => parseReleaseArguments(argv)),
        argv.join(" "),
      ).toBe("USAGE");
    }
  });

  it("refuses an untrusted repository, a version that is not one, and an asset name it may not ask for, before reading anything", async () => {
    const attempt = async (changes: Record<string, unknown>) => {
      try {
        await fetchRelease({
          out: "/nonexistent",
          repository: REPOSITORY,
          trustState: "/nonexistent",
          verifierArchive: "/nonexistent",
          version: VERSION,
          ...changes,
        });
      } catch (error) {
        return error instanceof AuthorizationError ? error.code : "OTHER";
      }
      return undefined;
    };
    expect(await attempt({ repository: "ZayinSoftware/Elsewhere" })).toBe("REPOSITORY_NOT_TRUSTED");
    expect(await attempt({ version: "main" })).toBe("USAGE");
    for (const assets of [
      ["ekklesia-release-manifest.json"],
      ["ekklesia-release-authorization.sigstore.json"],
      ["a.tgz", "a.tgz"],
      ["../a.tgz"],
      [".hidden"],
    ]) {
      expect(await attempt({ assets }), assets.join(" ")).toBe("USAGE");
    }
  });
});
