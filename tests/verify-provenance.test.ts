import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  GITHUB_ACTIONS_ISSUER as AUTHORIZATION_ISSUER,
  GITHUB_HOSTED,
  RELEASE_REF,
  RELEASE_TRIGGER,
  RELEASE_WORKFLOW,
  SIGNERS,
} from "../deploy/scripts/release-authorization.mjs";
import { PUBLIC_PACKAGES } from "../scripts/package-release.ts";
import { STAGING_EVIDENCE_FORMAT, type StagingRun } from "../scripts/publish-package-train.ts";
import {
  attestationsUrl,
  auditProblems,
  auditSignatures,
  type BundleVerifier,
  certificateProblems,
  checkProvenance,
  derUtf8String,
  EKKLESIA_RELEASE_IDENTITY,
  type ExpectedBuild,
  expectedCertificateExtensions,
  FULCIO_OID,
  GITHUB_ACTIONS_ISSUER,
  IN_TOTO_PAYLOAD_TYPE,
  integrityHex,
  type NpmRunner,
  npmPurl,
  type ProvenanceError,
  parseProvenanceArguments,
  pinnedSigstore,
  releaseFacts,
  releaseIdentity,
  runInvocationUri,
  SLSA_PROVENANCE_V1,
  signerIdentity,
  stagingRuns,
  statementProblems,
  type VerifiedSigner,
  verifyProvenance,
} from "../scripts/verify-provenance.ts";

/**
 * The npm provenance verifier (ADR 0108 §6), with a stand-in for Sigstore's cryptography: what it
 * requires of the certificate, the statement, the registry, the release manifest and the staging
 * evidence. `tests/package-publication.integration.ts` proves the same code against a real npm
 * provenance bundle with the Sigstore libraries inside the pinned npm.
 */

const REGISTRY = "https://registry.example/";
const VERSION = "0.2.11";
const BASE = "86ae907f59458508e3277666cdd214f5bd7c1078";
const COMMIT = "3c1d0b4c7e2fa1e5b0d4c7a9e8f6b5a4c3d2e1f0";
const RUN: StagingRun = { attempt: "1", id: "26312671957" };
const BUILD: ExpectedBuild = { commit: BASE, identity: EKKLESIA_RELEASE_IDENTITY, run: RUN };

const scratch: string[] = [];
afterEach(async () => {
  await Promise.all(scratch.splice(0).map((dir) => rm(dir, { force: true, recursive: true })));
});

function integrityOf(name: string): string {
  return `sha512-${createHash("sha512").update(`${name}@${VERSION}`).digest("base64")}`;
}

/** A DER UTF8String, as Fulcio writes its v2 extensions. */
function der(text: string): Buffer {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length < 0x80) return Buffer.concat([Buffer.from([0x0c, bytes.length]), bytes]);
  if (bytes.length < 0x100) return Buffer.concat([Buffer.from([0x0c, 0x81, bytes.length]), bytes]);
  return Buffer.concat([Buffer.from([0x0c, 0x82, bytes.length >> 8, bytes.length & 0xff]), bytes]);
}

/** The certificate Fulcio issues to the release workflow's job. */
function signerFor(
  build: ExpectedBuild,
  change: Record<string, string | null> = {},
): VerifiedSigner {
  const values = { ...expectedCertificateExtensions(build), ...change };
  return {
    extensions: [
      { oid: "2.5.29.15", value: Buffer.from("03020780", "hex") },
      ...Object.entries(values)
        .filter((entry): entry is [string, string] => entry[1] !== null)
        .map(([oid, value]) => ({ oid, value: der(value) })),
    ],
    issuer: GITHUB_ACTIONS_ISSUER,
    subjectAlternativeName: signerIdentity(build.identity),
  };
}

/** The statement npm 11.21.3 writes in GitHub Actions (libnpmpublish's provenance.js). */
function statementFor(name: string, build: ExpectedBuild = BUILD) {
  const { identity } = build;
  return {
    _type: "https://in-toto.io/Statement/v1",
    predicate: {
      buildDefinition: {
        buildType: "https://slsa-framework.github.io/github-actions-buildtypes/workflow/v1",
        externalParameters: {
          workflow: {
            path: identity.workflowPath,
            ref: identity.ref,
            repository: `https://github.com/${identity.repository}`,
          },
        },
        internalParameters: {
          github: {
            event_name: identity.trigger,
            repository_id: identity.repositoryId,
            repository_owner_id: identity.ownerId,
          },
        },
        resolvedDependencies: [
          {
            digest: { gitCommit: build.commit },
            uri: `git+https://github.com/${identity.repository}@${identity.ref}`,
          },
        ],
      },
      runDetails: {
        builder: { id: "https://github.com/actions/runner/github-hosted" },
        metadata: { invocationId: runInvocationUri(identity, build.run) },
      },
    },
    predicateType: SLSA_PROVENANCE_V1,
    subject: [
      {
        digest: { sha512: integrityHex(integrityOf(name)) },
        name: npmPurl(name, VERSION),
      },
    ],
  };
}

function bundleFor(statement: unknown, payloadType = IN_TOTO_PAYLOAD_TYPE) {
  return {
    dsseEnvelope: {
      payload: Buffer.from(JSON.stringify(statement)).toString("base64"),
      payloadType,
      signatures: [{ keyid: "", sig: "c2lnbmF0dXJl" }],
    },
    mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json",
    verificationMaterial: { tlogEntries: [{ logIndex: "123456789" }] },
  };
}

function attestationsFor(statement: unknown) {
  return {
    attestations: [
      {
        bundle: { dsseEnvelope: {}, mediaType: "publish" },
        predicateType: "https://github.com/npm/attestation/tree/main/specs/publish/v0.1",
      },
      { bundle: bundleFor(statement), predicateType: SLSA_PROVENANCE_V1 },
    ],
  };
}

function versionFor(name: string, overrides: Record<string, unknown> = {}) {
  return {
    dist: {
      attestations: {
        provenance: { predicateType: SLSA_PROVENANCE_V1 },
        url: attestationsUrl(REGISTRY, name, VERSION),
      },
      integrity: integrityOf(name),
      ...overrides,
    },
    name,
    version: VERSION,
  };
}

/** A stand-in for Sigstore: it checks the policy it is given and returns the certificate. */
function verifierReturning(signer: VerifiedSigner, calls: unknown[] = []): BundleVerifier {
  return {
    verify(bundle, policy) {
      calls.push({ bundle, policy });
      return signer;
    },
  };
}

const subject = (name: string) => ({ integrity: integrityOf(name), name, version: VERSION });

describe("the release's identity", () => {
  it("is the release workflow on main, by repository name and numeric IDs, started by hand on GitHub's runners", () => {
    expect(signerIdentity(EKKLESIA_RELEASE_IDENTITY)).toBe(
      "https://github.com/ZayinSoftware/Ekklesia/.github/workflows/release.yml@refs/heads/main",
    );
    expect(EKKLESIA_RELEASE_IDENTITY).toMatchObject({
      ownerId: "364608089",
      repositoryId: "1482789428",
      runner: "github-hosted",
      trigger: "workflow_dispatch",
    });
    expect(Object.isFrozen(EKKLESIA_RELEASE_IDENTITY)).toBe(true);
    expect(runInvocationUri(EKKLESIA_RELEASE_IDENTITY, RUN)).toBe(
      "https://github.com/ZayinSoftware/Ekklesia/actions/runs/26312671957/attempts/1",
    );
    expect(GITHUB_ACTIONS_ISSUER).toBe("https://token.actions.githubusercontent.com");
  });

  it("comes from the one definition the release authorization pins, so the two cannot disagree", () => {
    const pinned = SIGNERS["ZayinSoftware/Ekklesia"];
    expect(EKKLESIA_RELEASE_IDENTITY).toEqual({
      ownerId: pinned.ownerId,
      ref: RELEASE_REF,
      repository: "ZayinSoftware/Ekklesia",
      repositoryId: pinned.repositoryId,
      runner: GITHUB_HOSTED,
      server: "https://github.com",
      trigger: RELEASE_TRIGGER,
      workflowPath: RELEASE_WORKFLOW,
    });
    expect(GITHUB_ACTIONS_ISSUER).toBe(AUTHORIZATION_ISSUER);
    // Each pinned repository has its own; one that is not pinned has none.
    expect(releaseIdentity("ZayinSoftware/Signage")).toMatchObject({
      repositoryId: SIGNERS["ZayinSoftware/Signage"].repositoryId,
    });
    expect(() => releaseIdentity("someone/Ekklesia")).toThrow(/REPOSITORY_NOT_TRUSTED/u);
  });

  it("names packages and digests as npm's attestations do", () => {
    expect(npmPurl("@ekklesia/module-sdk", "0.2.11")).toBe("pkg:npm/%40ekklesia/module-sdk@0.2.11");
    expect(npmPurl("sigstore", "4.1.1")).toBe("pkg:npm/sigstore@4.1.1");
    const digest = createHash("sha512").update("x").digest();
    expect(integrityHex(`sha512-${digest.toString("base64")}`)).toBe(digest.toString("hex"));
    expect(integrityHex("sha1-AAAA")).toBeUndefined();
    expect(integrityHex(`sha512-${digest.subarray(1).toString("base64")}`)).toBeUndefined();
    expect(attestationsUrl(REGISTRY, "@ekklesia/ui", VERSION)).toBe(
      "https://registry.example/-/npm/v1/attestations/@ekklesia%2fui@0.2.11",
    );
  });

  it("reads Fulcio's DER strings, short and long, and nothing else", () => {
    expect(derUtf8String(der("refs/heads/main"))).toBe("refs/heads/main");
    const long = `https://github.com/${"a".repeat(200)}`;
    expect(derUtf8String(der(long))).toBe(long);
    expect(derUtf8String(Buffer.from("refs/heads/main"))).toBeUndefined();
    expect(derUtf8String(Buffer.concat([der("main"), Buffer.from("x")]))).toBeUndefined();
    expect(derUtf8String(Buffer.from([0x0c, 0x81, 0x05, 0x61]))).toBeUndefined();
    expect(derUtf8String(Buffer.from([0x0c]))).toBeUndefined();
  });
});

describe("the signing certificate", () => {
  it("accepts the release workflow's certificate for this base commit and run", () => {
    expect(certificateProblems(signerFor(BUILD), BUILD)).toEqual([]);
  });

  it("refuses every other workflow, ref, repository, owner, trigger, runner, commit or run", () => {
    const changes: Record<string, Record<string, string | null>> = {
      "a reusable workflow elsewhere": {
        [FULCIO_OID.buildSignerUri]:
          "https://github.com/example/shared/.github/workflows/publish.yml@refs/heads/main",
      },
      "another workflow file": {
        [FULCIO_OID.buildConfigUri]:
          "https://github.com/ZayinSoftware/Ekklesia/.github/workflows/ci.yml@refs/heads/main",
      },
      "another ref": { [FULCIO_OID.sourceRepositoryRef]: "refs/heads/release" },
      "a re-created repository": { [FULCIO_OID.sourceRepositoryIdentifier]: "1" },
      "a transferred repository": { [FULCIO_OID.sourceRepositoryOwnerIdentifier]: "2" },
      "a renamed repository": {
        [FULCIO_OID.sourceRepositoryUri]: "https://github.com/ZayinSoftware/Ekklesia-old",
      },
      "a push": { [FULCIO_OID.buildTrigger]: "push" },
      "a self-hosted runner": { [FULCIO_OID.runnerEnvironment]: "self-hosted" },
      "another commit": { [FULCIO_OID.sourceRepositoryDigest]: COMMIT },
      "another workflow commit": { [FULCIO_OID.buildSignerDigest]: COMMIT },
      "another run": {
        [FULCIO_OID.runInvocationUri]:
          "https://github.com/ZayinSoftware/Ekklesia/actions/runs/26312671957/attempts/2",
      },
      "another issuer extension": { [FULCIO_OID.issuer]: "https://accounts.example" },
      "no trigger at all": { [FULCIO_OID.buildTrigger]: null },
    };
    for (const [name, change] of Object.entries(changes)) {
      expect(certificateProblems(signerFor(BUILD, change), BUILD), name).not.toEqual([]);
    }
    const good = signerFor(BUILD);
    expect(
      certificateProblems({ ...good, subjectAlternativeName: "https://example/" }, BUILD),
    ).not.toEqual([]);
    expect(certificateProblems({ ...good, issuer: "https://accounts.example" }, BUILD)).not.toEqual(
      [],
    );
    // A second value of an extension is ambiguous, so it is refused whatever it says.
    const doubled = {
      ...good,
      extensions: [...good.extensions, { oid: FULCIO_OID.buildTrigger, value: der("push") }],
    };
    expect(certificateProblems(doubled, BUILD)).not.toEqual([]);
    // Raw text where Fulcio writes DER is not read as the value.
    const raw = {
      ...good,
      extensions: good.extensions.map((entry) =>
        entry.oid === FULCIO_OID.buildTrigger
          ? { oid: entry.oid, value: Buffer.from("workflow_dispatch") }
          : entry,
      ),
    };
    expect(certificateProblems(raw, BUILD)).not.toEqual([]);
  });
});

describe("the provenance statement", () => {
  it("accepts the statement npm makes in the release workflow", () => {
    expect(statementProblems(statementFor("@ekklesia/ui"), subject("@ekklesia/ui"), BUILD)).toEqual(
      [],
    );
  });

  it("refuses another package, other bytes, another source, workflow, ref, trigger, builder or run", () => {
    const good = statementFor("@ekklesia/ui");
    const edits: Record<string, (statement: ReturnType<typeof statementFor>) => void> = {
      "another package": (s) => {
        (s.subject[0] as { name: string }).name = npmPurl("@ekklesia/contracts", VERSION);
      },
      "other bytes": (s) => {
        (s.subject[0] as { digest: { sha512: unknown } }).digest.sha512 = "00".repeat(64);
      },
      "two subjects": (s) => {
        s.subject.push(s.subject[0] as (typeof s.subject)[number]);
      },
      "an old statement type": (s) => {
        s._type = "https://in-toto.io/Statement/v0.1";
      },
      "another predicate": (s) => {
        s.predicateType = "https://slsa.dev/provenance/v0.2";
      },
      "another build type": (s) => {
        s.predicate.buildDefinition.buildType = "https://example/build";
      },
      "another repository": (s) => {
        s.predicate.buildDefinition.externalParameters.workflow.repository =
          "https://github.com/example/fork";
      },
      "another workflow": (s) => {
        s.predicate.buildDefinition.externalParameters.workflow.path = ".github/workflows/ci.yml";
      },
      "another ref": (s) => {
        s.predicate.buildDefinition.externalParameters.workflow.ref = "refs/heads/release";
      },
      "a push": (s) => {
        s.predicate.buildDefinition.internalParameters.github.event_name = "push";
      },
      "another repository ID": (s) => {
        s.predicate.buildDefinition.internalParameters.github.repository_id = "1";
      },
      "another owner ID": (s) => {
        s.predicate.buildDefinition.internalParameters.github.repository_owner_id = "1";
      },
      "another commit": (s) => {
        (
          s.predicate.buildDefinition.resolvedDependencies[0] as { digest: { gitCommit: string } }
        ).digest.gitCommit = COMMIT;
      },
      "another source ref": (s) => {
        (s.predicate.buildDefinition.resolvedDependencies[0] as { uri: string }).uri =
          "git+https://github.com/ZayinSoftware/Ekklesia@refs/heads/release";
      },
      "two sources": (s) => {
        s.predicate.buildDefinition.resolvedDependencies.push(
          s.predicate.buildDefinition.resolvedDependencies[0] as never,
        );
      },
      "a self-hosted runner": (s) => {
        s.predicate.runDetails.builder.id = "https://github.com/actions/runner/self-hosted";
      },
      "another run": (s) => {
        s.predicate.runDetails.metadata.invocationId = runInvocationUri(EKKLESIA_RELEASE_IDENTITY, {
          attempt: "1",
          id: "1",
        });
      },
    };
    for (const [name, edit] of Object.entries(edits)) {
      const statement = structuredClone(good);
      edit(statement);
      expect(statementProblems(statement, subject("@ekklesia/ui"), BUILD), name).not.toEqual([]);
    }
    expect(statementProblems("not a statement", subject("@ekklesia/ui"), BUILD)).not.toEqual([]);
  });
});

describe("one version's provenance, as the registry serves it", () => {
  const name = "@ekklesia/ui";
  const check = (overrides: Partial<Parameters<typeof checkProvenance>[0]> = {}) =>
    checkProvenance({
      attestations: attestationsFor(statementFor(name)),
      build: BUILD,
      registry: REGISTRY,
      subject: subject(name),
      verifier: verifierReturning(signerFor(BUILD)),
      version: versionFor(name),
      ...overrides,
    });

  it("verifies the one SLSA bundle with Sigstore, for the workflow's identity, and records its digest", () => {
    const calls: { bundle: unknown; policy: unknown }[] = [];
    const result = check({ verifier: verifierReturning(signerFor(BUILD), calls) });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.policy).toEqual({
      identity: signerIdentity(EKKLESIA_RELEASE_IDENTITY),
      issuer: GITHUB_ACTIONS_ISSUER,
    });
    const served = attestationsFor(statementFor(name)).attestations[1]?.bundle;
    expect(calls[0]?.bundle).toEqual(served);
    expect(result).toEqual({
      bundleSha256: createHash("sha256").update(JSON.stringify(served)).digest("hex"),
      predicateType: SLSA_PROVENANCE_V1,
      transparencyLogIndex: "123456789",
    });
  });

  it("fails closed on anything missing, ambiguous, unverifiable or different", () => {
    const twoBundles = attestationsFor(statementFor(name));
    twoBundles.attestations.push(twoBundles.attestations[1] as never);
    const cases: Record<string, Partial<Parameters<typeof checkProvenance>[0]>> = {
      "an unpublished version": { version: undefined },
      "another integrity": { version: versionFor(name, { integrity: integrityOf("other") }) },
      "no attestations": { version: versionFor(name, { attestations: undefined }) },
      "attestations of another version": {
        version: versionFor(name, {
          attestations: {
            provenance: { predicateType: SLSA_PROVENANCE_V1 },
            url: attestationsUrl(REGISTRY, name, "0.2.10"),
          },
        }),
      },
      "no provenance recorded": {
        version: versionFor(name, {
          attestations: { url: attestationsUrl(REGISTRY, name, VERSION) },
        }),
      },
      "no provenance bundle": { attestations: { attestations: [] } },
      "two provenance bundles": { attestations: twoBundles },
      "no document": { attestations: undefined },
      "not an in-toto statement": {
        attestations: {
          attestations: [
            {
              bundle: bundleFor(statementFor(name), "text/plain"),
              predicateType: SLSA_PROVENANCE_V1,
            },
          ],
        },
      },
      "a signature Sigstore refuses": {
        verifier: {
          verify() {
            throw Object.assign(new Error("raw library detail"), { code: "SIGNATURE_ERROR" });
          },
        },
      },
      "a certificate for another run": {
        verifier: verifierReturning(signerFor({ ...BUILD, run: { attempt: "2", id: RUN.id } })),
      },
      "a statement for another commit": {
        attestations: attestationsFor(statementFor(name, { ...BUILD, commit: COMMIT })),
      },
    };
    for (const [label, overrides] of Object.entries(cases)) {
      let caught: unknown;
      try {
        check(overrides);
      } catch (error) {
        caught = error;
      }
      expect(caught, label).toMatchObject({ code: "PROVENANCE_FAILED" });
      // The library's own message never reaches the output; its code does.
      expect(JSON.stringify((caught as ProvenanceError).problems), label).not.toContain(
        "raw library detail",
      );
    }
  });
});

describe("the release and its staging evidence", () => {
  const packages = PUBLIC_PACKAGES.map((entry) => subject(entry.name));
  const manifest = (overrides: Record<string, unknown> = {}) =>
    Buffer.from(
      JSON.stringify({
        base: BASE,
        commit: COMMIT,
        packages,
        repository: "ZayinSoftware/Ekklesia",
        version: VERSION,
        ...overrides,
      }),
    );
  const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const evidence = (
    change: (entry: Record<string, unknown>, index: number) => unknown = (e) => e,
  ) => ({
    packageTrain: { manifestSha256: "f".repeat(64), revision: COMMIT, version: VERSION },
    packages: packages.map((entry, index) =>
      change(
        {
          integrity: entry.integrity,
          name: entry.name,
          run: { attempt: "1", id: `2631267195${index}` },
          stageId: `00000000-0000-4000-8000-00000000000${index}`,
          state: "published",
          version: VERSION,
        },
        index,
      ),
    ),
    registry: REGISTRY,
    stagingEvidence: STAGING_EVIDENCE_FORMAT,
    stagingTag: "ekklesia-staging",
  });

  it("reads only the manifest prepare sealed, for this repository and exactly the nine packages", () => {
    const good = manifest();
    expect(releaseFacts(good, sha256(good), EKKLESIA_RELEASE_IDENTITY)).toMatchObject({
      base: BASE,
      commit: COMMIT,
      version: VERSION,
    });
    expect(() => releaseFacts(good, "0".repeat(64), EKKLESIA_RELEASE_IDENTITY)).toThrow(
      /not the one prepare sealed/u,
    );
    for (const [label, bytes] of Object.entries({
      "another repository": manifest({ repository: "example/fork" }),
      "a malformed base": manifest({ base: "main" }),
      "a development version": manifest({ version: "0.2.0-development" }),
      "eight packages": manifest({ packages: packages.slice(1) }),
      "a package twice": manifest({ packages: [...packages, packages[0]] }),
      "another version of a package": manifest({
        packages: packages.map((entry, index) =>
          index === 0 ? { ...entry, version: "0.2.10" } : entry,
        ),
      }),
    })) {
      expect(() => releaseFacts(bytes, sha256(bytes), EKKLESIA_RELEASE_IDENTITY), label).toThrow();
    }
  });

  it("takes each package's staging run from this release's evidence, and refuses evidence without it", () => {
    const facts = releaseFacts(manifest(), sha256(manifest()), EKKLESIA_RELEASE_IDENTITY);
    const runs = stagingRuns(evidence(), facts, REGISTRY);
    expect(runs.get(packages[0]?.name ?? "")).toEqual({ attempt: "1", id: "26312671950" });
    const refusals: Record<string, unknown> = {
      "not evidence": { packages: [] },
      "another release": { ...evidence(), packageTrain: { revision: BASE, version: VERSION } },
      "another registry": { ...evidence(), registry: "https://elsewhere.example/" },
      "no run": evidence((entry, index) => (index === 3 ? { ...entry, run: undefined } : entry)),
      "a malformed run": evidence((entry, index) =>
        index === 3 ? { ...entry, run: { attempt: "1", id: "x" } } : entry,
      ),
      "no stage": evidence((entry, index) =>
        index === 3 ? { ...entry, stageId: undefined } : entry,
      ),
      "other bytes": evidence((entry, index) =>
        index === 3 ? { ...entry, integrity: integrityOf("other") } : entry,
      ),
      "a package missing": { ...evidence(), packages: evidence().packages.slice(1) },
    };
    for (const [label, value] of Object.entries(refusals)) {
      expect(() => stagingRuns(value, facts, REGISTRY), label).toThrow(
        expect.objectContaining({ code: "INVALID_EVIDENCE" }),
      );
    }
  });

  it("verifies the whole release read anonymously, then npm audit signatures, and writes the record", async () => {
    const releaseManifest = manifest();
    const staged = evidence();
    const requests: { url: string; headers: Headers }[] = [];
    const statements = new Map(
      packages.map((entry, index) => [
        entry.name,
        statementFor(entry.name, { ...BUILD, run: { attempt: "1", id: `2631267195${index}` } }),
      ]),
    );
    const registryFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      requests.push({ headers: new Headers(init?.headers), url });
      for (const entry of packages) {
        if (url === `${REGISTRY}${entry.name.replace("/", "%2f")}`) {
          return Response.json({
            name: entry.name,
            versions: { [VERSION]: versionFor(entry.name) },
          });
        }
        if (url === attestationsUrl(REGISTRY, entry.name, VERSION)) {
          return Response.json(attestationsFor(statements.get(entry.name)));
        }
      }
      return Response.json({}, { status: 404 });
    }) as typeof fetch;
    const verifier: BundleVerifier = {
      verify(bundle) {
        const statement = JSON.parse(
          Buffer.from(
            String((bundle as { dsseEnvelope: { payload: string } }).dsseEnvelope.payload),
            "base64",
          ).toString(),
        );
        const invocation = String(statement.predicate.runDetails.metadata.invocationId);
        const id = /runs\/(\d+)\//u.exec(invocation)?.[1] ?? "";
        return signerFor({ ...BUILD, run: { attempt: "1", id } });
      },
    };
    const npmCalls: string[][] = [];
    const runNpm: NpmRunner = async (args) => {
      npmCalls.push([...args]);
      if (args[0] === "install") return { exitCode: 0, stdout: "" };
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          invalid: [],
          missing: [],
          verified: packages.map((entry) => ({
            attestations: { provenance: { predicateType: SLSA_PROVENANCE_V1 } },
            name: entry.name,
            version: VERSION,
          })),
        }),
      };
    };
    const record = await verifyProvenance({
      evidence: staged,
      fetch: registryFetch,
      now: () => new Date("2026-12-06T00:00:00Z"),
      registry: REGISTRY,
      releaseManifest,
      releaseManifestSha256: sha256(releaseManifest),
      runNpm,
      verifier,
    });
    expect(record).toMatchObject({
      auditSignatures: "passed",
      provenanceRecord: 1,
      registry: REGISTRY,
      release: {
        base: BASE,
        commit: COMMIT,
        releaseManifestSha256: sha256(releaseManifest),
        version: VERSION,
      },
      signer: {
        identity: signerIdentity(EKKLESIA_RELEASE_IDENTITY),
        issuer: GITHUB_ACTIONS_ISSUER,
      },
      verifiedAt: "2026-12-06T00:00:00.000Z",
    });
    expect(record.packages.map((entry) => entry.name)).toEqual(packages.map((entry) => entry.name));
    expect(record.packages[4]?.run).toEqual({ attempt: "1", id: "26312671954" });
    expect(requests.every((request) => !request.headers.has("authorization"))).toBe(true);
    expect(npmCalls.map((call) => call.slice(0, 2).join(" "))).toEqual([
      "install --ignore-scripts",
      "audit signatures",
    ]);

    // One package staged by another run than the evidence says: nothing is written.
    statements.set(
      packages[2]?.name ?? "",
      statementFor(packages[2]?.name ?? "", { ...BUILD, run: { attempt: "1", id: "99" } }),
    );
    await expect(
      verifyProvenance({
        evidence: staged,
        fetch: registryFetch,
        registry: REGISTRY,
        releaseManifest,
        releaseManifestSha256: sha256(releaseManifest),
        runNpm,
        verifier,
      }),
    ).rejects.toMatchObject({ code: "PROVENANCE_FAILED" });
  });
});

describe("npm audit signatures", () => {
  const packages = [
    { name: "@ekklesia/contracts", version: VERSION },
    { name: "@ekklesia/ui", version: VERSION },
  ];
  const verified = packages.map((entry) => ({
    ...entry,
    attestations: { provenance: { predicateType: SLSA_PROVENANCE_V1 } },
  }));

  it("passes only with no invalid or missing signature and a verified attestation for each package", () => {
    const pass = JSON.stringify({ invalid: [], missing: [], verified });
    expect(auditProblems(pass, 0, packages)).toEqual([]);
    expect(auditProblems("not json", 0, packages)).not.toEqual([]);
    expect(auditProblems(JSON.stringify({ invalid: [], missing: [] }), 0, packages)).not.toEqual(
      [],
    );
    expect(
      auditProblems(
        JSON.stringify({ invalid: [{ name: "zod", version: "4.4.3" }], missing: [], verified }),
        1,
        packages,
      ),
    ).toEqual(["zod@4.4.3 has an invalid signature or attestation"]);
    expect(
      auditProblems(
        JSON.stringify({
          invalid: [],
          missing: [{ name: "@ekklesia/ui", version: VERSION }],
          verified,
        }),
        1,
        packages,
      ),
    ).not.toEqual([]);
    expect(
      auditProblems(
        JSON.stringify({ invalid: [], missing: [], verified: verified.slice(1) }),
        0,
        packages,
      ),
    ).toEqual([`npm audit signatures verified no provenance for @ekklesia/contracts@${VERSION}`]);
    expect(auditProblems(pass, 1, packages)).toEqual(["npm audit signatures did not pass"]);
  });

  it("installs exactly these versions with no script and no credential, from the registry alone", async () => {
    const seen: { args: readonly string[]; cwd: string; env: Readonly<Record<string, string>> }[] =
      [];
    const files: Record<string, string> = {};
    const runNpm: NpmRunner = async (args, options) => {
      seen.push({ args, cwd: options.cwd, env: options.env });
      if (args[0] === "install") {
        files.packageJson = await readFile(path.join(options.cwd, "package.json"), "utf8");
        files.npmrc = await readFile(options.env.npm_config_userconfig ?? "", "utf8");
        files.globalNpmrc = await readFile(options.env.npm_config_globalconfig ?? "", "utf8");
        return { exitCode: 0, stdout: "" };
      }
      return { exitCode: 0, stdout: JSON.stringify({ invalid: [], missing: [], verified }) };
    };
    await auditSignatures({ packages, path: "/usr/bin", registry: REGISTRY, run: runNpm });
    expect(seen.map((call) => call.args)).toEqual([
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
      ["audit", "signatures", "--json", "--include-attestations"],
    ]);
    expect(JSON.parse(files.packageJson ?? "{}").dependencies).toEqual({
      "@ekklesia/contracts": VERSION,
      "@ekklesia/ui": VERSION,
    });
    expect(files.npmrc).toBe(`registry=${REGISTRY}\n@ekklesia:registry=${REGISTRY}\n`);
    expect(files.globalNpmrc).toBe("");
    for (const call of seen) {
      expect(Object.keys(call.env).sort()).toEqual([
        "HOME",
        "PATH",
        "npm_config_audit",
        "npm_config_cache",
        "npm_config_fund",
        "npm_config_globalconfig",
        "npm_config_ignore_scripts",
        "npm_config_update_notifier",
        "npm_config_userconfig",
      ]);
      expect(call.env.npm_config_ignore_scripts).toBe("true");
    }
    const failing: NpmRunner = async (args) =>
      args[0] === "install" ? { exitCode: 1, stdout: "" } : { exitCode: 0, stdout: "" };
    await expect(
      auditSignatures({ packages, registry: REGISTRY, run: failing }),
    ).rejects.toMatchObject({ code: "REGISTRY_UNAVAILABLE" });
  });
});

describe("the command line and the pinned npm", () => {
  const all = [
    "--release-manifest",
    "release-prepared/ekklesia-release-manifest.json",
    "--release-manifest-sha256",
    "a".repeat(64),
    "--evidence",
    "staging-evidence.json",
    "--registry",
    "https://registry.npmjs.org/",
    "--npm-cli",
    "npm/package/bin/npm-cli.js",
    "--out",
    "provenance-record.json",
  ];

  it("takes every input once and offers nothing that skips or weakens the verification", () => {
    expect(parseProvenanceArguments(all)).toMatchObject({ npmCli: "npm/package/bin/npm-cli.js" });
    for (const argv of [
      all.slice(2),
      [...all, "--allow-http"],
      [...all, "--trusted-root", "root.json"],
      [...all, "--out", "again.json"],
      all.map((value) => (value === "--npm-cli" ? "--npm" : value)),
    ]) {
      expect(() => parseProvenanceArguments(argv), argv.join(" ")).toThrow(
        expect.objectContaining({ code: "INVALID_OPTIONS" }),
      );
    }
  });

  it("loads Sigstore only from the pinned npm's own dependencies", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "ekklesia-pinned-npm-"));
    scratch.push(root);
    // A library beside the npm, where Node's resolution would find it, but not inside it.
    const outside = path.join(root, "node_modules", "@sigstore", "bundle");
    await mkdir(outside, { recursive: true });
    await writeFile(
      path.join(outside, "package.json"),
      '{"name":"@sigstore/bundle","main":"index.js"}',
    );
    await writeFile(path.join(outside, "index.js"), "module.exports = {};");
    const npm = path.join(root, "npm");
    await mkdir(path.join(npm, "bin"), { recursive: true });
    await writeFile(path.join(npm, "package.json"), '{"name":"npm"}');
    await expect(
      pinnedSigstore(path.join(npm, "bin", "npm-cli.js"), { kind: "fixed", trustedRoot: {} }),
    ).rejects.toMatchObject({ code: "VERIFIER_UNAVAILABLE" });
    await expect(
      pinnedSigstore(path.join(root, "missing", "bin", "npm-cli.js"), {
        kind: "fixed",
        trustedRoot: {},
      }),
    ).rejects.toMatchObject({ code: "VERIFIER_UNAVAILABLE" });
  });
});
