// The installer test's GitHub (scripts/test-installer.sh; ADR 0108 §15, §18). TEST-ONLY: nothing here
// is used by an installation or a real release, and nothing here contacts GitHub.
//
//   node scripts/lib/installer-github.ts --tls-key <file> --tls-cert <file> --ca <file>
//     --network <Docker network> --release-checkout <clone> --module-checkout <clone>
//     --verifier <gh archive> --module <package> --bogus-module <package> --newer-modules <directory>
//     --out <file>
//   node scripts/lib/installer-github.ts --cases upgrade --tls-key <file> --tls-cert <file> --ca <file>
//     --network <Docker network> --release-checkout <clone> --verifier <gh archive> --out <file>
//   node scripts/lib/installer-github.ts --cases candidate --published <version> --version <version>
//     --tls-key <file> --tls-cert <file> --ca <file> --network <Docker network>
//     --release-checkout <clone> --verifier <gh archive> --out <file>
//
// `--cases upgrade` (scripts/test-upgrade-host.sh; ADR 0102 §5, slice S9-2b; ADR 0152) makes only
// releases of Ekklesia, and no module: an older one at the fixture base, and a newer one whose parent is
// a commit on main that adds one Core migration, so an upgrade between them applies a real migration. It
// also makes two that say they can be updated to and undone, as drafts until the test publishes them:
// one that brings another migration and services no installer knows, and one that doesn't start.
//
// `--cases candidate` (scripts/test-setup-servers.sh, `upgrade`) makes the release that is published now,
// at its own commit, and the one that would follow it, of the commit under test. It makes no module's.
// Its checkout is a clone with the whole history, which has the published release's commit.
//
// It runs the fake GitHub (scripts/lib/fake-github) under GitHub's own host names on port 443, with the
// test's certificate, in a container on its own Docker network whose aliases are those names: the
// installer reaches it exactly as it reaches GitHub, through name resolution and a CA file the test
// controls, so product code has no test-only switch. It then makes everything the installer's release
// and module tests read:
//
// - the harness's own copies of the installer, in both checkouts: committed, so the installer accepts
//   the checkout as clean, with its release helpers on this test's network instead of the host's and
//   its verifier given the test Sigstore instance's trust root (ADR 0108 §18: "The harness adds the
//   test trust root to its own copy of the installer");
// - ZayinSoftware/Ekklesia: main, and a release commit per case, with their tags, branches and
//   releases, each authorized by a release authorization the test Sigstore instance signs for the
//   release workflow's identity (or deliberately not, for a refusal);
// - ZayinSoftware/Signage: releases of a disposable module, authorized for Signage's own identity. The
//   newer ones that can be installed are drafts until the test publishes them;
// - cli/cli: the pinned verifier's real release archive, which the installer acquires from it.
//
// It writes what the tests need (each case's commit, the releases' ids, a writer's token) to <out>,
// prints `ready`, and serves until it is stopped.

import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rename, writeFile } from "node:fs/promises";
import https from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { parseArgs } from "node:util";
import {
  AUTHORIZATION_BUNDLE_NAME,
  authorizationStatement,
  RELEASE_MANIFEST_NAME,
  SIGNERS,
  signerOf,
  VERIFIER,
  verifierArchive,
} from "../../deploy/scripts/release-authorization.mjs";
import { type SignOptions, testSigstore, type WorkflowRun } from "../../tests/test-sigstore.ts";
import { FakeGitHub } from "./fake-github/server.ts";

const { values } = parseArgs({
  options: {
    "tls-key": { type: "string" },
    "tls-cert": { type: "string" },
    ca: { type: "string" },
    network: { type: "string" },
    "release-checkout": { type: "string" },
    "module-checkout": { type: "string" },
    verifier: { type: "string" },
    module: { type: "string" },
    "bogus-module": { type: "string" },
    "newer-modules": { type: "string" },
    out: { type: "string" },
    cases: { type: "string" },
    published: { type: "string" },
    version: { type: "string" },
  },
  strict: true,
});
const option = (name: keyof typeof values): string => {
  const value = values[name];
  if (typeof value !== "string" || value === "") throw new Error(`--${name} is required`);
  return value;
};

const MODE = values.cases ?? "release";
if (!["release", "upgrade", "candidate"].includes(MODE)) {
  throw new Error("--cases is release, upgrade or candidate");
}
const CORE = "ZayinSoftware/Ekklesia";
const SIGNAGE = "ZayinSoftware/Signage";
const RUN_ID = "26312671957";
const ca = await readFile(option("ca"));
const sigstore = testSigstore();
const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

// --- Processes ------------------------------------------------------------------------------------

function run(command: string, args: readonly string[], cwd?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(out).toString("utf8").trim());
      else
        reject(new Error(`${command} ${args[0]} failed: ${Buffer.concat(err).toString("utf8")}`));
    });
  });
}

const IDENTITY = ["-c", "user.name=Release fixture", "-c", "user.email=fixture@installer.test"];
/** Git in a checkout of the test's own, reaching the fake on this host by GitHub's name. */
const git = (directory: string, ...args: string[]) =>
  run(
    "git",
    [
      "-c",
      `safe.directory=${directory}`,
      "-c",
      "http.curloptResolve=github.com:443:127.0.0.1",
      "-c",
      `http.sslCAInfo=${option("ca")}`,
      ...IDENTITY,
      "-C",
      directory,
      ...args,
    ],
    directory,
  );

// --- The fake, and its REST API ---------------------------------------------------------------------

const github = new FakeGitHub({
  githubHostNames: { address: "0.0.0.0", port: 443 },
  tls: { cert: await readFile(option("tls-cert")), key: await readFile(option("tls-key")) },
});
await github.start();
// The installer reads releases anonymously: one call per release, many runs.
github.setAnonymousRateLimit(1_000_000);
const writer = github.addUser("release-fixture", { orgAdmin: true });
for (const [owner, name] of [
  ["ZayinSoftware", "Ekklesia"],
  ["ZayinSoftware", "Signage"],
  ["cli", "cli"],
] as const) {
  github.createRepository({ immutableReleases: true, name, owner });
  github.setCollaborator(`${owner}/${name}`, writer.login, "admin");
}
// A repository whose Git answers every request with a redirect to Ekklesia's: the installer's Git
// must refuse it rather than follow it to another repository or origin.
github.addFault({
  fault: {
    kind: "redirect",
    location: "https://github.com/ZayinSoftware/Ekklesia.git/info/refs?service=git-upload-pack",
  },
  path: "/ZayinSoftware/Redirected.git/*",
  role: "web",
  times: 1_000_000,
});
const pushUrl = (repository: string) =>
  `https://x-access-token:${writer.token}@github.com/${repository}.git`;

function request(
  host: string,
  method: string,
  route: string,
  body?: Buffer | string,
  contentType = "application/json",
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const outgoing = https.request(
      {
        ca,
        headers: {
          accept: "application/vnd.github+json",
          authorization: `Bearer ${writer.token}`,
          "content-type": contentType,
          host,
        },
        host: "127.0.0.1",
        method,
        path: route,
        port: 443,
        servername: host,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          if ((response.statusCode ?? 0) >= 300) {
            reject(new Error(`${method} ${route}: ${response.statusCode} ${text}`));
          } else {
            resolve(text === "" ? undefined : JSON.parse(text));
          }
        });
      },
    );
    outgoing.on("error", reject);
    outgoing.end(body);
  });
}

interface Asset {
  readonly name: string;
  readonly bytes: Buffer;
}

/** A release made as the release workflow makes one: a draft, its assets, then published. */
async function publishRelease(
  repository: string,
  tag: string,
  commit: string,
  assets: readonly Asset[],
  { flaggedPrerelease = false, draft = false } = {},
): Promise<number> {
  const created = (await request(
    "api.github.com",
    "POST",
    `/repos/${repository}/releases`,
    JSON.stringify({
      draft: true,
      name: tag,
      prerelease: flaggedPrerelease,
      tag_name: tag,
      target_commitish: commit,
    }),
  )) as { id: number };
  for (const asset of assets) {
    await request(
      "uploads.github.com",
      "POST",
      `/repos/${repository}/releases/${created.id}/assets?name=${encodeURIComponent(asset.name)}`,
      asset.bytes,
      "application/octet-stream",
    );
  }
  if (!draft) {
    await request(
      "api.github.com",
      "PATCH",
      `/repos/${repository}/releases/${created.id}`,
      JSON.stringify({ draft: false }),
    );
  }
  return created.id;
}

// --- The harness's own copy of the installer ----------------------------------------------------

const TRUSTED_ROOT = "deploy/scripts/test-trusted-root.jsonl";
const HELPER_CA = "deploy/scripts/test-github-ca.crt";

/**
 * The installer as the shipped one, but for two things only a test may change: its release helpers
 * run on this test's network, where GitHub's names resolve to the fake, and its verifier is given the
 * test Sigstore instance's trust root. A candidate's helpers are given the test's CA too, since nothing
 * else can: the setup line takes no answers. Each change must apply exactly once, or the shipped
 * installer has changed in a way this test must be taught.
 */
async function harnessCopy(checkout: string): Promise<void> {
  const replaceOnce = async (file: string, pattern: RegExp, replacement: string) => {
    const target = path.join(checkout, file);
    const source = await readFile(target, "utf8");
    const found = source.match(pattern);
    if (found?.length !== 1) throw new Error(`${file}: the harness's change does not apply once`);
    await writeFile(target, source.replace(pattern, replacement));
  };
  await replaceOnce(
    "deploy/ekklesia-install",
    /^readonly RELEASE_HELPER_NETWORK=host$/gmu,
    `readonly RELEASE_HELPER_NETWORK=${option("network")}`,
  );
  await replaceOnce(
    "deploy/scripts/release-authorization.mjs",
    /"--format",\s*"json",/gu,
    `"--format", "json", "--custom-trusted-root", "/run/release/scripts/${path.basename(TRUSTED_ROOT)}",`,
  );
  await writeFile(path.join(checkout, TRUSTED_ROOT), sigstore.trustedRoot);
  if (MODE === "candidate") {
    await replaceOnce(
      "deploy/ekklesia-install",
      /^ {4}(?="\$\{options\[@\]\}" --entrypoint node "\$node_image" \/run\/release\/)/gmu,
      `    --env NODE_EXTRA_CA_CERTS=/run/release/scripts/${path.basename(HELPER_CA)} `,
    );
    await writeFile(path.join(checkout, HELPER_CA), ca);
  }
}

// --- Release manifests and authorizations ---------------------------------------------------------

interface Composition {
  readonly repository: string;
  readonly version: string;
  readonly commit: string;
  readonly base: string;
  readonly prerelease: boolean;
  /** Every asset the manifest seals. */
  readonly sealed: readonly Asset[];
  readonly packages: readonly { name: string; version: string; integrity: string }[];
}

function manifestOf(composition: Composition): Record<string, unknown> {
  const { base, commit, prerelease, repository, version } = composition;
  return {
    assets: composition.sealed.map((asset) => ({
      name: asset.name,
      sha256: sha256(asset.bytes),
      size: asset.bytes.length,
    })),
    base,
    branch: `release/v${version}`,
    commit,
    images: [],
    main: {
      ci: { checkedCommit: base, checks: [], commit: base, kind: "push" },
      rules: [{ type: "pull_request" }, { type: "required_status_checks" }],
    },
    packages: composition.packages,
    prerelease,
    releaseManifest: 1,
    repository,
    tag: `v${version}`,
    version,
    workflowRun: RUN_ID,
  };
}

const json = (value: unknown) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);

function statementOf(composition: Composition, manifestBytes: Buffer): Record<string, unknown> {
  const core = composition.repository === CORE;
  return authorizationStatement({
    assets: composition.sealed.map((asset) => ({ name: asset.name, sha256: sha256(asset.bytes) })),
    manifestBytes,
    manifestName: RELEASE_MANIFEST_NAME,
    packages: composition.packages.map((entry, index) => ({
      ...entry,
      provenance: {
        bundleSha256: sha256(`bundle ${index}`),
        transparencyLogIndex: `${700 + index}`,
      },
    })),
    run: { attempt: "1", id: RUN_ID },
    // Every check the repository's signer requires, each a pass.
    verification: SIGNERS[core ? CORE : SIGNAGE].checks.map((check) => ({ check, result: "pass" })),
  });
}

/** The release workflow's run that signs a release of `repository` from `base`. */
function workflowRun(repository: string, base: string): WorkflowRun {
  const signer = signerOf(repository);
  return {
    commit: base,
    ownerId: signer.ownerId,
    ref: "refs/heads/main",
    repository,
    repositoryId: signer.repositoryId,
    runAttempt: "1",
    runId: RUN_ID,
    runner: "github-hosted",
    trigger: "workflow_dispatch",
    workflow: ".github/workflows/release.yml",
  };
}

/** Changes a statement after it was built for another manifest: it then covers `manifestBytes`. */
function coveringManifest(statement: Record<string, unknown>, manifestBytes: Buffer) {
  const digest = sha256(manifestBytes);
  const subjects = statement.subject as { digest: { sha256: string } }[];
  (subjects[0] as { digest: { sha256: string } }).digest.sha256 = digest;
  (statement.predicate as { manifest: { sha256: string } }).manifest.sha256 = digest;
  return statement;
}

interface Variation {
  /**
   * The composition the statement is first built for, when the release's own could never be
   * authorized (the release workflow builds none for it): its statement is moved onto the release's
   * manifest, and `statement` makes it describe the release.
   */
  readonly builtFor?: Composition;
  /** The manifest the release carries, as bytes, from the one the composition describes. */
  readonly manifest?: (manifest: Record<string, unknown>) => Buffer;
  /** Changes the statement, before it is signed. */
  readonly statement?: (statement: Record<string, unknown>, manifestBytes: Buffer) => void;
  readonly run?: Partial<WorkflowRun>;
  readonly sign?: SignOptions;
  readonly omit?: readonly string[];
  readonly flaggedPrerelease?: boolean;
  readonly draft?: boolean;
  readonly mutable?: boolean;
}

/** One release's assets: its sealed files, its manifest and its authorization's bundle. */
function releaseAssets(composition: Composition, variation: Variation, extra: readonly Asset[]) {
  const manifest = manifestOf(composition);
  const manifestBytes = variation.manifest?.(manifest) ?? json(manifest);
  let statement: Record<string, unknown>;
  try {
    statement = statementOf(composition, manifestBytes);
  } catch {
    // A manifest the authorization could never be built for: the well-formed one's, moved onto it.
    const builtFor = variation.builtFor ?? composition;
    statement = coveringManifest(statementOf(builtFor, json(manifestOf(builtFor))), manifestBytes);
  }
  variation.statement?.(statement, manifestBytes);
  const bundle = sigstore.signStatement(
    statement,
    { ...workflowRun(composition.repository, composition.base), ...variation.run },
    variation.sign,
  );
  return [
    ...composition.sealed,
    ...extra,
    { bytes: manifestBytes, name: RELEASE_MANIFEST_NAME },
    { bytes: Buffer.from(JSON.stringify(bundle)), name: AUTHORIZATION_BUNDLE_NAME },
  ].filter((asset) => !(variation.omit ?? []).includes(asset.name));
}

async function authorizedRelease(
  composition: Composition,
  variation: Variation = {},
  extra: readonly Asset[] = [],
): Promise<number> {
  const { repository } = composition;
  const assets = releaseAssets(composition, variation, extra);
  if (variation.mutable === true) github.setImmutableReleases(repository, false);
  try {
    return await publishRelease(repository, `v${composition.version}`, composition.commit, assets, {
      draft: variation.draft === true,
      flaggedPrerelease: variation.flaggedPrerelease ?? composition.prerelease,
    });
  } finally {
    if (variation.mutable === true) github.setImmutableReleases(repository, true);
  }
}

// --- Ekklesia's releases ---------------------------------------------------------------------------

/**
 * The cases the release tests install or refuse, each a version whose commit states it. `refs` says
 * what GitHub's Git holds for it: `both` its tag and release branch at its commit; `local` neither; `branch` only
 * the branch, until the test publishes the release and pushes its tag;
 * `tag-elsewhere` and `branch-elsewhere` one of them at the base commit instead.
 */
interface Case {
  readonly refs?: "both" | "local" | "branch" | "tag-elsewhere" | "branch-elsewhere";
  readonly prerelease?: boolean;
  /** No release at all. */
  readonly unreleased?: boolean;
  /** One that is really published: its commit, tag and parent are its own. */
  readonly published?: boolean;
  /** The release commit's parent: the base (default), a commit off main, or main's own child. */
  readonly parent?: "base" | "unreviewed" | "side" | "migration" | "services" | "broken";
  /** Ekklesia's whole public train (default), or all of it but its first package, signed as such. */
  readonly train?: "whole" | "partial";
  readonly variation?: Variation;
}

/** The manifest without main's protection record: a copy, so the authorization is the good one's. */
const unprotected = (manifest: Record<string, unknown>) =>
  json(Object.fromEntries(Object.entries(manifest).filter(([key]) => key !== "main")));
const RELEASE_CASES: Readonly<Record<string, Case>> = {
  "0.9.0": { prerelease: true },
  "0.9.1": { refs: "local" },
  "0.9.2": { refs: "tag-elsewhere" },
  "0.9.3": { refs: "branch-elsewhere" },
  "0.9.4": { unreleased: true },
  "0.9.5": { variation: { draft: true } },
  "0.9.6": {},
  "0.9.7": { variation: { mutable: true } },
  "0.9.8": { variation: { manifest: () => Buffer.from("this is not a manifest\n") } },
  "0.9.9": {
    variation: {
      manifest: (manifest) => Buffer.concat([json(manifest), Buffer.alloc(2 * 1024 * 1024, " ")]),
    },
  },
  "0.9.10": { variation: { omit: [RELEASE_MANIFEST_NAME] } },
  "0.9.11": {},
  "0.9.12": { variation: { omit: [AUTHORIZATION_BUNDLE_NAME] } },
  "0.9.13": { variation: { sign: { tamperSignature: true } } },
  "0.9.14": { variation: { run: { workflow: ".github/workflows/other.yml" } } },
  "0.9.15": { variation: { run: { ref: "refs/heads/feature" } } },
  "0.9.16": { variation: { run: { runner: "self-hosted" } } },
  "0.9.17": { variation: { run: { repositoryId: "1482789429" } } },
  "0.9.18": {
    // Signed for another manifest than the one the release carries.
    variation: {
      statement: (statement, manifestBytes) =>
        coveringManifest(statement, Buffer.concat([manifestBytes, Buffer.from(" ")])),
    },
  },
  "0.9.19": { variation: { manifest: unprotected } },
  "0.9.20": {
    // The authorization leaves out a file the manifest seals.
    variation: {
      statement: (statement) => {
        const predicate = statement.predicate as { assets: { name: string }[] };
        predicate.assets = predicate.assets.filter((asset) => asset.name !== "SHA256SUMS");
        statement.subject = (statement.subject as { name: string }[]).filter(
          (subject) => subject.name !== "SHA256SUMS",
        );
      },
    },
  },
  "0.9.21": { prerelease: true, variation: { flaggedPrerelease: false } },
  "0.9.22": { parent: "unreviewed" },
  "0.9.23": { parent: "side" },
  // Signed by the release workflow, validly, but dispatched by another trigger.
  "0.9.24": { variation: { run: { trigger: "push" } } },
  // A validly signed release of all of the train but one package.
  "0.9.25": { train: "partial" },
};

/** What a release's manifest says about an update to it (ADR 0152 §14), from each version it was tried from. */
const updatedFrom = (...from: string[]): Variation => ({
  draft: true,
  manifest: (manifest) =>
    json({ ...manifest, update: { attended: [], from, previousImagesOpen: [] } }),
});
/**
 * The upgrade's releases (`--cases upgrade`): the older at the fixture base, the newer at main's commit
 * that adds a migration, and two that can be tried and undone (updatedFrom): at main's commit that adds
 * another migration and two made-up services, and at the one whose API ends as it starts. All full
 * releases, so none needs PRERELEASE.
 */
const UPGRADE_CASES: Readonly<Record<string, Case>> = {
  "0.9.30": {},
  "0.9.31": { parent: "migration" },
  "0.9.32": { parent: "services", refs: "branch", variation: updatedFrom("0.9.30", "0.9.31") },
  "0.9.33": { parent: "broken", refs: "branch", variation: updatedFrom("0.9.32") },
};
/** Both are pre-releases, as every release before 1.0 is. */
const candidateCases = (): Readonly<Record<string, Case>> => ({
  [option("published")]: { prerelease: true, published: true },
  [option("version")]: { prerelease: true },
});
const CASES =
  MODE === "candidate" ? candidateCases() : MODE === "upgrade" ? UPGRADE_CASES : RELEASE_CASES;

const releaseCheckout = option("release-checkout");
const commits: Record<string, string> = {};
const releases: Record<string, number> = {};

// The fixture base: the commit under test, as one root commit (a shallow clone cannot be pushed), with
// the harness's own copy of the installer. It is main. A candidate's has its history, which the published
// release's base is in.
await git(
  releaseCheckout,
  "checkout",
  "-q",
  MODE === "candidate" ? "-B" : "--orphan",
  "fixture-base",
);
await harnessCopy(releaseCheckout);
await git(releaseCheckout, "add", "-A");
await git(
  releaseCheckout,
  "commit",
  "-q",
  "-m",
  "Fixture base: the harness's own copy of the installer",
);
const base = await git(releaseCheckout, "rev-parse", "HEAD");
// A change that never reached main, and one on a branch beside it.
await writeFile(path.join(releaseCheckout, "UNREVIEWED"), "a change that never reached main\n");
await git(releaseCheckout, "add", "UNREVIEWED");
await git(releaseCheckout, "commit", "-q", "-m", "An unreviewed change");
const unreviewed = await git(releaseCheckout, "rev-parse", "HEAD");
await git(releaseCheckout, "checkout", "-q", base);
await writeFile(path.join(releaseCheckout, "SIDE"), "a change on a branch beside main\n");
await git(releaseCheckout, "add", "SIDE");
await git(releaseCheckout, "commit", "-q", "-m", "A change beside main");
const side = await git(releaseCheckout, "rev-parse", "HEAD");

/**
 * Upgrade cases only: a child of a commit that adds one Core migration, as a real one is shipped (its
 * SQL, both journals, and the newest tag the runner's checks describe). Additive: one index on an
 * existing table, `ekklesia_core_verification_<name>_idx`, which changes no privilege, function, trigger
 * or record.
 */
async function addMigration(
  parent: string,
  name: string,
): Promise<{ commit: string; tag: string }> {
  const index = `ekklesia_core_verification_${name}_idx`;
  await git(releaseCheckout, "checkout", "-q", parent);
  const meta = path.join(releaseCheckout, "core", "drizzle", "meta");
  const journal = JSON.parse(await readFile(path.join(meta, "_journal.json"), "utf8")) as {
    entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[];
  };
  const last = journal.entries.at(-1);
  if (last === undefined) throw new Error("Core has no migration to follow");
  const idx = last.idx + 1;
  const tag = `${String(idx).padStart(4, "0")}_${name}`;
  journal.entries.push({
    breakpoints: true,
    idx,
    tag,
    version: last.version,
    when: last.when + 1000,
  });
  await writeFile(path.join(meta, "_journal.json"), `${JSON.stringify(journal, null, 2)}\n`);
  // Its snapshot, as drizzle-kit would write it: the last one's schema with the index, chained to it.
  const previous = `${String(last.idx).padStart(4, "0")}_snapshot.json`;
  const snapshot = JSON.parse(await readFile(path.join(meta, previous), "utf8")) as {
    id: string;
    prevId: string;
    tables: Record<string, { indexes: Record<string, unknown> }>;
  };
  const verification = snapshot.tables["public.ekklesia_core_verification"];
  if (verification === undefined) throw new Error(`${previous} has no verification table`);
  verification.indexes[index] = {
    columns: [{ asc: true, expression: "expires_at", isExpression: false, nulls: "last" }],
    concurrently: false,
    isUnique: false,
    method: "btree",
    name: index,
    with: {},
  };
  snapshot.prevId = snapshot.id;
  snapshot.id = randomUUID();
  await writeFile(
    path.join(meta, `${String(idx).padStart(4, "0")}_snapshot.json`),
    `${JSON.stringify(snapshot, null, 2)}\n`,
  );
  const policy = JSON.parse(await readFile(path.join(meta, "_ekklesia.json"), "utf8")) as {
    entries: { tag: string; destructive: { mode: string } }[];
  };
  policy.entries.push({ destructive: { mode: "none" }, tag });
  await writeFile(path.join(meta, "_ekklesia.json"), `${JSON.stringify(policy, null, 2)}\n`);
  await writeFile(
    path.join(releaseCheckout, "core", "drizzle", `${tag}.sql`),
    `-- The installer's upgrade test (TEST-ONLY): one additive index.\nCREATE INDEX "${index}" ON "ekklesia_core_verification" USING btree ("expires_at");`,
  );
  const source = path.join(releaseCheckout, "core", "src", "migrations", "core-source.ts");
  const text = await readFile(source, "utf8");
  const newest = /^export const NEWEST_CORE_MIGRATION_TAG = "[0-9a-z_]+";$/gmu;
  if (text.match(newest)?.length !== 1)
    throw new Error("core-source.ts: the newest tag is not found once");
  await writeFile(
    source,
    text.replace(newest, `export const NEWEST_CORE_MIGRATION_TAG = "${tag}";`),
  );
  await git(releaseCheckout, "add", "-A");
  await git(releaseCheckout, "commit", "-q", "-m", `A Core migration, ${tag}`);
  return { commit: await git(releaseCheckout, "rev-parse", "HEAD"), tag };
}
/**
 * Upgrade cases only: a child of a commit that changes the Compose file, as a release brings a service
 * that the installed release's installer has never heard of. `tried` says that it starts while the
 * release is on trial, and could reach out of this host; `later` says nothing of its start. Both stop
 * before the copy of the next update.
 */
async function addServices(parent: string): Promise<string> {
  await git(releaseCheckout, "checkout", "-q", parent);
  const file = path.join(releaseCheckout, "deploy", "compose.yaml");
  const service = (name: string, labels: readonly string[]) =>
    [
      `  ${name}:`,
      "    <<: *ekklesia-hardening",
      `    image: \${EKKLESIA_IMAGE:?EKKLESIA_IMAGE is required}`,
      "    restart: unless-stopped",
      "    healthcheck:",
      '      test: ["CMD", "true"]',
      "      interval: 5s",
      "    labels:",
      ...labels.map((label) => `      org.ekklesia.${label}`),
      `    command: ["node", "-e", "setInterval(() => {}, 1000); process.on('SIGTERM', () => process.exit(0))"]`,
      "    networks:",
      "      data: {}",
      "      egress: {}",
      "",
      "",
    ].join("\n");
  const text = await readFile(file, "utf8");
  const [before, after, ...more] = text.split(/^(?=networks:$)/mu);
  if (before === undefined || after === undefined || more.length > 0)
    throw new Error("compose.yaml: its networks are not found once");
  const services =
    service("tried", ["update-start: trial", 'update-stop: "2 10"']) +
    service("later", ['update-stop: "1 10"']);
  await writeFile(file, `${before}${services}${after}`);
  await git(releaseCheckout, "commit", "-q", "-a", "-m", "Two made-up services");
  return git(releaseCheckout, "rev-parse", "HEAD");
}

/**
 * Upgrade cases only: a child of a commit whose API ends as it starts. Not by its command: with backups, the
 * installer's own overlay states that one, and an API with a command of the release's would run after all.
 */
async function breakTheApi(parent: string): Promise<string> {
  await git(releaseCheckout, "checkout", "-q", parent);
  const file = path.join(releaseCheckout, "deploy", "compose.yaml");
  const text = await readFile(file, "utf8");
  const environment = /^ {2}api:\n(?: {4}.*\n)*? {4}environment:\n/gmu;
  if (text.match(environment)?.length !== 1)
    throw new Error("compose.yaml: the API's environment is not found once");
  await writeFile(
    file,
    text.replace(environment, (api) => `${api}      NODE_OPTIONS: --import=/nowhere.mjs\n`),
  );
  await git(releaseCheckout, "commit", "-q", "-a", "-m", "An API that ends as it starts");
  return git(releaseCheckout, "rev-parse", "HEAD");
}

const upgrades =
  MODE === "upgrade"
    ? await (async () => {
        const migration = await addMigration(base, "upgrade_proof");
        const second = await addMigration(migration.commit, "trial_proof");
        const services = await addServices(second.commit);
        return { broken: await breakTheApi(services), migration, second, services };
      })()
    : undefined;
const migration = upgrades?.migration;
const main = upgrades?.broken ?? base;
const parents: Readonly<Record<string, string>> = {
  base,
  broken: main,
  migration: migration?.commit ?? base,
  services: upgrades?.services ?? base,
  side,
  unreviewed,
};

const refspecs = [`${main}:refs/heads/main`, `${side}:refs/heads/side`];
const publishedBases: Record<string, string> = {};
for (const [version, kind] of Object.entries(CASES)) {
  if (kind.published === true) {
    const [commit, parent] = (
      await git(releaseCheckout, "rev-parse", `v${version}^{commit}`, `v${version}^{commit}^`)
    ).split("\n") as [string, string];
    commits[version] = commit;
    publishedBases[version] = parent;
    refspecs.push(
      `refs/tags/v${version}:refs/tags/v${version}`,
      `${commit}:refs/heads/release/v${version}`,
    );
    continue;
  }
  const parent = parents[kind.parent ?? "base"] as string;
  await git(releaseCheckout, "checkout", "-q", parent);
  await run(process.execPath, ["scripts/release-version.ts", version], releaseCheckout);
  await git(releaseCheckout, "commit", "-q", "-a", "-m", `Release ${version}`);
  const commit = await git(releaseCheckout, "rev-parse", "HEAD");
  commits[version] = commit;
  await git(releaseCheckout, "tag", "-a", `v${version}`, "-m", `Release ${version}`, commit);
  const refs = kind.refs ?? "both";
  if (refs === "local") continue;
  if (refs !== "branch") {
    refspecs.push(
      `${refs === "tag-elsewhere" ? base : `refs/tags/v${version}`}:refs/tags/v${version}`,
    );
  }
  refspecs.push(`${refs === "branch-elsewhere" ? base : commit}:refs/heads/release/v${version}`);
}
await git(releaseCheckout, "push", "-q", pushUrl(CORE), ...refspecs);

/** Ekklesia's whole public train, as its release seals it: a tarball for each package, and the sums. */
const train = (version: string): Asset[] => [
  ...SIGNERS[CORE].packages.map((name) => ({
    bytes: Buffer.from(`${name} ${version} tarball\n`),
    name: `${name.slice(1).replace("/", "-")}-${version}.tgz`,
  })),
  { bytes: Buffer.from(`sums for ${version}\n`), name: "SHA256SUMS" },
];
/**
 * A partial train's authorization, as the release workflow would never sign one: built for the whole
 * train, then without the first package and its tarball, so that it agrees with the partial
 * manifest in every other way, and only the train is wrong.
 */
function partialTrain(whole: Composition): Variation {
  const [left] = whole.packages;
  const [tarball] = whole.sealed;
  if (left === undefined || tarball === undefined) throw new Error("the train is empty");
  return {
    builtFor: whole,
    statement: (statement) => {
      const predicate = statement.predicate as {
        assets: { name: string }[];
        packages: { name: string }[];
      };
      predicate.assets = predicate.assets.filter((asset) => asset.name !== tarball.name);
      predicate.packages = predicate.packages.filter((entry) => entry.name !== left.name);
      statement.subject = (statement.subject as { name: string }[]).filter(
        (subject) => subject.name !== tarball.name,
      );
    },
  };
}
for (const [version, kind] of Object.entries(CASES)) {
  if (kind.unreleased === true || !["both", "branch"].includes(kind.refs ?? "both")) continue;
  const whole = train(version);
  // A partial train leaves out the first package and its tarball.
  const kept = (_: unknown, index: number) => kind.train !== "partial" || index !== 0;
  const sealed = whole.filter(kept);
  const commit = commits[version] as string;
  const packages = SIGNERS[CORE].packages.map((name, index) => ({
    integrity: `sha512-${createHash("sha512")
      .update(whole[index]?.bytes ?? "")
      .digest("base64")}`,
    name,
    version,
  }));
  const composition: Composition = {
    base:
      publishedBases[version] ??
      (kind.parent === "unreviewed" ? base : (parents[kind.parent ?? "base"] as string)),
    // 0.9.6's manifest names another commit than its tag, branch and checkout do.
    commit: version === "0.9.6" ? base : commit,
    packages: packages.filter(kept),
    prerelease: kind.prerelease === true,
    repository: CORE,
    sealed,
    version,
  };
  releases[version] = await authorizedRelease(
    composition,
    kind.train === "partial"
      ? { ...kind.variation, ...partialTrain({ ...composition, packages, sealed: whole }) }
      : kind.variation,
  );
}

// --- A first-party module's releases ---------------------------------------------------------------

// Release cases only: the upgrade's cases install no module.
const moduleCommits: Record<string, string> = {};
if (MODE === "release") {
  const moduleCheckout = option("module-checkout");
  // Signage's repository holds the disposable module's releases: the installer pins the identity of
  // each repository in the reviewed module catalog, and this module is catalogued as Signage's.
  const moduleSource = await mkdtemp(path.join(tmpdir(), "module-"));
  await run("git", ["init", "-q", "--initial-branch=main", moduleSource]);
  await writeFile(path.join(moduleSource, "README.md"), "A disposable first-party module.\n");
  await git(moduleSource, "add", "README.md");
  await git(moduleSource, "commit", "-q", "-m", "Module base");
  const moduleBase = await git(moduleSource, "rev-parse", "HEAD");
  const modulePackage = await readFile(option("module"));
  const bogusPackage = await readFile(option("bogus-module"));
  const newerModule = (version: string) =>
    readFile(path.join(option("newer-modules"), `example-${version}-any.tar.gz`));
  const MODULES: Readonly<
    Record<string, { bytes: Buffer; variation?: Variation; sealed?: boolean }>
  > = {
    "0.1.0": { bytes: modulePackage },
    // A package the image's own verifier refuses: authorized, with the right digest.
    "0.1.1": { bytes: bogusPackage },
    // The authorization does not cover the package the release carries.
    "0.1.2": { bytes: modulePackage, sealed: false },
    // Signed by another repository's release workflow.
    "0.1.3": { bytes: modulePackage, variation: { run: workflowRun(CORE, moduleBase) } },
    // Versions that reach beyond their tables as they start, one of which doesn't start: published when
    // the test comes to them.
    "0.1.5": { bytes: await newerModule("0.1.5"), variation: { draft: true } },
    "0.1.6": { bytes: await newerModule("0.1.6"), variation: { draft: true } },
    // The module's updates, without and with a migration: published when the test comes to them.
    "0.2.0": { bytes: await newerModule("0.2.0"), variation: { draft: true } },
    // One that the version before can go on after.
    "0.2.1": { bytes: await newerModule("0.2.1"), variation: { draft: true } },
    "0.3.0": { bytes: await newerModule("0.3.0"), variation: { draft: true } },
    // One that looks around when it is looked at with another release of the platform.
    "0.4.0": { bytes: await newerModule("0.4.0"), variation: { draft: true } },
  };
  const moduleRefspecs = [`${moduleBase}:refs/heads/main`];
  for (const version of Object.keys(MODULES)) {
    await git(moduleSource, "checkout", "-q", moduleBase);
    await writeFile(path.join(moduleSource, "VERSION"), `${version}\n`);
    await git(moduleSource, "add", "VERSION");
    await git(moduleSource, "commit", "-q", "-m", `Release ${version}`);
    moduleCommits[version] = await git(moduleSource, "rev-parse", "HEAD");
    await git(moduleSource, "tag", "-a", `v${version}`, "-m", `Release ${version}`);
    moduleRefspecs.push(
      `refs/tags/v${version}:refs/tags/v${version}`,
      `${moduleCommits[version]}:refs/heads/release/v${version}`,
    );
  }
  await git(moduleSource, "push", "-q", pushUrl(SIGNAGE), ...moduleRefspecs);
  for (const [version, module] of Object.entries(MODULES)) {
    const asset = { bytes: module.bytes, name: `example-${version}-any.tar.gz` };
    const composition: Composition = {
      base: moduleBase,
      commit: moduleCommits[version] as string,
      packages: [],
      prerelease: true,
      repository: SIGNAGE,
      sealed: module.sealed === false ? [] : [asset],
      version,
    };
    await authorizedRelease(composition, module.variation, module.sealed === false ? [asset] : []);
  }

  // The module test's checkout: the commit under test, the harness's own copy of the installer, and
  // the module in the catalog, as Signage's.
  await harnessCopy(moduleCheckout);
  const catalog = path.join(moduleCheckout, "deploy", "module-catalog");
  await writeFile(
    catalog,
    `${await readFile(catalog, "utf8")}example https://github.com/${SIGNAGE}\n`,
  );
  await git(moduleCheckout, "add", "-A");
  await git(
    moduleCheckout,
    "commit",
    "-q",
    "-m",
    "test: the harness's own installer, and a disposable module",
  );
}

// --- The pinned verifier's own release --------------------------------------------------------------

const archive = verifierArchive();
const archiveBytes = await readFile(option("verifier"));
if (archive === undefined || sha256(archiveBytes) !== archive.sha256) {
  throw new Error("the verifier archive given is not this machine's pinned one");
}
const verifierSource = await mkdtemp(path.join(tmpdir(), "verifier-"));
await run("git", ["init", "-q", "--initial-branch=trunk", verifierSource]);
await writeFile(
  path.join(verifierSource, "README.md"),
  "The GitHub CLI, as far as this test needs it.\n",
);
await git(verifierSource, "add", "README.md");
await git(verifierSource, "commit", "-q", "-m", "GitHub CLI");
const verifierCommit = await git(verifierSource, "rev-parse", "HEAD");
await git(
  verifierSource,
  "push",
  "-q",
  pushUrl(VERIFIER.repository),
  `${verifierCommit}:refs/heads/main`,
);
await publishRelease(VERIFIER.repository, `v${VERIFIER.version}`, verifierCommit, [
  { bytes: archiveBytes, name: archive.file },
]);

// --- Ready ------------------------------------------------------------------------------------------

const out = option("out");
await writeFile(
  `${out}.incoming`,
  `${JSON.stringify({ base, commits, main, migration: migration?.tag ?? null, moduleCommits, secondMigration: upgrades?.second.tag ?? null, releases, side, token: writer.token, unreviewed }, null, 2)}\n`,
);
await rename(`${out}.incoming`, out);
process.stdout.write("ready\n");
const stop = () => {
  github.stop().then(
    () => process.exit(0),
    () => process.exit(1),
  );
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
