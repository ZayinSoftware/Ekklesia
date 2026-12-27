#!/usr/bin/env bash
# The standalone consumer proof (ADR 0053): a module outside this repository consumes one package
# release train, the exact tarballs `scripts/package-release.ts` produced, and nothing else.
#
#   bash scripts/test-standalone-module.sh --release <release directory> [--allow-modified]
#
# The release directory is checked against its manifest first; then every @ekklesia/* package, the
# module's own and the ones they depend on, installs from those tarballs, with no workspace link and
# no Ekklesia source checkout. Third-party packages come from the local pnpm store the workspace
# install already filled, each pinned to the version the workspace lockfile resolved, so a release
# published since then is never chosen. The first install prefers that store (`--prefer-offline`):
# fully offline resolution also needs pnpm's registry metadata cache, which a fresh CI container
# need not hold (#239). pnpm may read metadata it lacks, but never picks a version from it: the pins
# choose every version, and the check below fails on any package the workspace lockfile lacks. The
# module then installs again from its lockfile alone, offline, type-checks every declaration it
# reaches (`skipLibCheck: false`), builds its backend and UI, packages with the release's own
# `@ekklesia/module-pack`, and verifies with Core's verifier.
#
# That module uses no Drizzle, and proves the packages never bring it. A second one does: the module
# template's schema and migrations, installed the same way, must build their declarations (#55) and
# generate a migration with the template's own `migration:generate` command (#31).
#
# `--allow-modified` accepts a release built from a modified source tree, for local development.
# Core must be built (`core/dist`): the module is verified with Core's own verifier.
set -euo pipefail

repository_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

fail() {
  echo "standalone consumer proof failed: $*" >&2
  exit 1
}

release="" allow_modified=""
while (($#)); do
  case "$1" in
  --release)
    release="${2:-}"
    shift 2 || fail "--release needs a directory"
    ;;
  --allow-modified)
    allow_modified=1
    shift
    ;;
  *) fail "usage: test-standalone-module.sh --release <release directory> [--allow-modified]" ;;
  esac
done
[[ -n "$release" && -d "$release" ]] || fail "no release directory given"

# Third-party packages come from the workspace install's own pnpm store, offline. pnpm chooses a
# store per file system, so the module, in a temporary directory, is pointed at it explicitly.
store="${EKKLESIA_PNPM_STORE:-$(dirname "$(cd "$repository_root" && pnpm store path)")}"

work="$(mktemp -d "${TMPDIR:-/tmp}/ekklesia-standalone-XXXXXX")"
trap 'rm -rf "$work"' EXIT

# The module installs from a copy beside it, named by a fixed relative path. pnpm names a file:
# tarball's install directory after that path, and the bundler keeps those names in its comments, so
# an absolute path would make the module package depend on where the release happened to sit. (From
# a registry, the directory is simply `<name>@<version>`.) The copy is what is checked and installed.
cp -R "$release" "$work/release"
release="$work/release"

echo "==> Checking the release against its manifest"
# Prints the train version, then one `name<TAB>file<TAB>integrity` line per package.
node --input-type=module - "$repository_root" "$release" "$allow_modified" >"$work/train.tsv" <<'EOF'
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [repositoryRoot, release, allowModified] = process.argv.slice(2);
const { PACKAGE_TRAIN_MANIFEST, releaseDirectoryProblems } = await import(
  pathToFileURL(path.join(repositoryRoot, "scripts", "package-release.ts")).href
);
const manifest = JSON.parse(readFileSync(path.join(release, PACKAGE_TRAIN_MANIFEST), "utf8"));
const files = new Map(readdirSync(release).map((file) => [file, readFileSync(path.join(release, file))]));
const problems = releaseDirectoryProblems(manifest, files);
if (manifest.source?.modified !== false && allowModified !== "1") {
  problems.push("the release was built from a modified source tree.");
}
if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(manifest.version);
for (const entry of manifest.packages) console.log(`${entry.name}\t${entry.file}\t${entry.integrity}`);
EOF
version="$(head -1 "$work/train.tsv")"
echo "    package train $version, $(($(wc -l <"$work/train.tsv") - 1)) packages"

module="$work/standalone-proof"
cp -R "$repository_root/tests/fixtures/standalone-module" "$module"
cp "$repository_root/LICENSE" "$module/LICENSE"

# The fixture pins the release's module-pack exactly, as every module repository must.
pinned="$(node -p 'require(process.argv[1]).devDependencies["@ekklesia/module-pack"]' "$module/package.json")"
[[ "$pinned" == "$version" ]] ||
  fail "the fixture pins @ekklesia/module-pack $pinned, not the release's $version"

# The third-party versions the workspace lockfile resolved, one `selector<TAB>version` line each.
# The module has no lockfile of its own yet, so pnpm would otherwise resolve each range against the
# registry metadata it last cached, and a workspace install refreshes that metadata: a release
# published after the lockfile was written (csstype 3.2.4, #233) would then be chosen, and it is not
# in the store. So a name the lockfile holds at one version is pinned to it everywhere, and a name
# it holds at several is pinned edge by edge, `parent@version>child`, as each package resolved it.
node --input-type=module - "$repository_root/pnpm-lock.yaml" >"$work/pins.tsv" <<'EOF'
import { readFileSync } from "node:fs";

const [lockfile] = process.argv.slice(2);
const lock = readFileSync(lockfile, "utf8");
const section = (name) => {
  const start = lock.indexOf(`\n${name}:\n`);
  if (start === -1) throw new Error(`the workspace lockfile has no ${name} section`);
  const rest = lock.slice(start + name.length + 3);
  const end = rest.search(/\n\S/u);
  return end === -1 ? rest : rest.slice(0, end);
};
// `'@scope/name@1.2.3(peer@4.5.6)'` -> ["@scope/name", "1.2.3"]: a peer suffix is not the version.
const split = (key) => {
  const bare = key.replace(/^'(.*)'$/u, "$1").replace(/\(.*$/u, "");
  const at = bare.lastIndexOf("@");
  return [bare.slice(0, at), bare.slice(at + 1)];
};
const ekklesia = (name) => name.startsWith("@ekklesia/");
const versions = new Map();
for (const match of section("packages").matchAll(/^ {2}(\S.*):$/gmu)) {
  const [name, version] = split(match[1]);
  if (!versions.has(name)) versions.set(name, new Set());
  versions.get(name).add(version);
}
const pins = new Map();
for (const [name, set] of versions) {
  if (!ekklesia(name) && set.size === 1) pins.set(name, [...set][0]);
}
let parent = null;
for (const line of section("snapshots").split("\n")) {
  const key = /^ {2}(\S.*):$/u.exec(line);
  if (key) {
    parent = split(key[1]);
    continue;
  }
  const dependency = /^ {6}'?([^':]+)'?: (\d\S*)$/u.exec(line);
  if (dependency === null || parent === null || ekklesia(parent[0])) continue;
  const [, child, resolved] = dependency;
  if (ekklesia(child) || (versions.get(child)?.size ?? 0) < 2) continue;
  const selector = `${parent.join("@")}>${child}`;
  const version = resolved.replace(/\(.*$/u, "");
  // The same package at one version resolves a dependency the same way in every peer context; if it
  // ever did not, no single pin would be right, and the edge is left to pnpm.
  pins.set(selector, pins.has(selector) && pins.get(selector) !== version ? null : version);
}
for (const [selector, version] of pins) if (version !== null) console.log(`${selector}\t${version}`);
EOF

# A module repository's own pnpm settings: esbuild (used by the UI build and the packager) runs its
# install script. And, for this proof only, every @ekklesia/* package resolves to its release
# tarball, exactly as it would to the published version, and every third-party package to the
# version the workspace lockfile resolved (above).
{
  echo "allowBuilds:"
  echo "  esbuild: true"
  echo "overrides:"
  tail -n +2 "$work/train.tsv" | while IFS=$'\t' read -r name file _; do
    echo "  \"$name\": \"file:../release/$file\""
  done
  while IFS=$'\t' read -r selector pinned_version; do
    echo "  \"$selector\": \"$pinned_version\""
  done <"$work/pins.tsv"
} >"$work/pnpm-workspace.yaml"
cp "$work/pnpm-workspace.yaml" "$module/pnpm-workspace.yaml"

# --prefer-offline, not --offline: resolving offline needs the registry metadata cache, and a store
# filled by a frozen-lockfile install does not reliably come with it (#239). The pins above, and the
# lockfile check below, keep every third-party version to the workspace lockfile's.
echo "==> Installing the module from the release tarballs, preferring the local store"
(cd "$module" && pnpm install --prefer-offline --store-dir "$store" --reporter=append-only >"$work/install.log" 2>&1) ||
  {
    tail -40 "$work/install.log" >&2
    fail "install (third-party packages come from the local store, at the workspace lockfile's versions: run pnpm install --frozen-lockfile in the workspace first)"
  }

echo "==> Checking the lockfile records each release artifact's own integrity"
node --input-type=module - "$module/pnpm-lock.yaml" "$work/train.tsv" <<'EOF'
import { readFileSync } from "node:fs";

const [lockfile, train] = process.argv.slice(2);
const lock = readFileSync(lockfile, "utf8");
const failures = [];
for (const line of readFileSync(train, "utf8").trim().split("\n").slice(1)) {
  const [name, file, integrity] = line.split("\t");
  // pnpm records a file: tarball under `<name>@file:<path>` with its computed integrity.
  const at = lock.indexOf(`\n  '${name}@file:`);
  const entry = at === -1 ? "" : lock.slice(at, lock.indexOf("\n\n", at));
  if (!entry.includes(file)) failures.push(`${name} is not installed from ${file}`);
  else if (!entry.includes(`integrity: ${integrity}`)) failures.push(`${name}'s integrity differs from the release manifest`);
}
if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}
EOF

echo "==> Reinstalling from the lockfile alone (--frozen-lockfile)"
rm -rf "$module/node_modules"
(cd "$module" && pnpm install --offline --frozen-lockfile --store-dir "$store" --reporter=append-only >"$work/frozen.log" 2>&1) ||
  { tail -40 "$work/frozen.log" >&2; fail "frozen-lockfile install"; }

echo "==> Checking what the install resolved"
(cd "$module" && node --input-type=module - "$module" "$version" "$repository_root/pnpm-lock.yaml" <<'EOF')
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const [moduleDirectory, version, workspaceLockfile] = process.argv.slice(2);
const modules = path.join(moduleDirectory, "node_modules");
const store = readdirSync(path.join(modules, ".pnpm"));
const failures = [];
// The Module SDK and its dependencies never pull Drizzle into a module that does not ask for it.
if (store.some((entry) => entry.startsWith("drizzle-orm@"))) failures.push("drizzle-orm is installed");
// One React, the module's own, shared by @ekklesia/ui.
const reacts = store.filter((entry) => /^react@/u.test(entry));
if (reacts.length !== 1) failures.push(`${reacts.length} copies of react are installed`);
const fromModule = createRequire(path.join(moduleDirectory, "package.json"));
const ui = realpathSync(path.join(modules, "@ekklesia", "ui", "package.json"));
if (realpathSync(fromModule.resolve("react")) !== realpathSync(createRequire(ui).resolve("react"))) {
  failures.push("@ekklesia/ui resolves a different react");
}
// @ekklesia/contracts is installed only because the packages above depend on it: never a direct
// dependency, and never reachable by name from the module's own code.
const own = JSON.parse(readFileSync(path.join(moduleDirectory, "package.json"), "utf8"));
for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
  if (own[field]?.["@ekklesia/contracts"] !== undefined) failures.push(`the module lists contracts in ${field}`);
}
if (existsSync(path.join(modules, "@ekklesia", "contracts"))) failures.push("contracts is a direct install");
if (!store.some((entry) => entry.startsWith("@ekklesia+contracts@"))) failures.push("contracts is not installed");
// Every Ekklesia package came from a tarball into the module's own store, never from a link, and
// each one, module-pack included, is exactly the release's version.
for (const name of readdirSync(path.join(modules, "@ekklesia"))) {
  const real = realpathSync(path.join(modules, "@ekklesia", name));
  if (!real.startsWith(path.join(modules, ".pnpm") + path.sep)) {
    failures.push(`@ekklesia/${name} is linked from outside the module`);
  }
  const installed = JSON.parse(readFileSync(path.join(real, "package.json"), "utf8"));
  if (installed.version !== version) failures.push(`@ekklesia/${name} is ${installed.version}`);
}
// Every third-party package is one the workspace lockfile resolved, at that version: the pins above
// leave nothing to a registry release the workspace never tested.
const packageKeys = (file) => {
  const text = readFileSync(file, "utf8");
  const start = text.indexOf("\npackages:\n");
  const end = text.indexOf("\nsnapshots:\n", start);
  return new Set([...text.slice(start, end).matchAll(/^ {2}'?([^'\s]+?)'?:$/gmu)].map((match) => match[1]));
};
const workspacePackages = packageKeys(workspaceLockfile);
for (const key of packageKeys(path.join(moduleDirectory, "pnpm-lock.yaml"))) {
  if (!key.startsWith("@ekklesia/") && !workspacePackages.has(key)) {
    failures.push(`${key} is not in the workspace lockfile`);
  }
}
if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}
EOF

# The published declarations must stand on their own: no package may name a module a consumer has
# not installed (Drizzle above all), and the fixture checks every declaration it reaches.
for project in tsconfig.json tsconfig.ui.json; do
  (cd "$module" && ./node_modules/.bin/tsc --showConfig --project "$project") |
    node -e 'const c = JSON.parse(require("fs").readFileSync(0, "utf8")); if (c.compilerOptions.skipLibCheck !== false) process.exit(1);' ||
    fail "$project does not typecheck with skipLibCheck: false"
done

echo "==> Typechecking (skipLibCheck: false) and building"
(cd "$module" && pnpm run typecheck && pnpm run build) >"$work/build.log" 2>&1 ||
  { tail -40 "$work/build.log" >&2; fail "typecheck or build"; }

# The packager needs no workspace file: the module's Node.js range is its own engines.node. The
# binary is run directly, because pnpm would re-resolve the module without the proof's overrides.
rm "$module/pnpm-workspace.yaml"

echo "==> Packaging with the release's @ekklesia/module-pack"
(cd "$module" && ./node_modules/.bin/ekklesia-pack-module --module . --target any --out "$work/out" \
  --license-file LICENSE --source-revision 86ae907f59458508e3277666cdd214f5bd7c1078)
archive="$work/out/standalone-proof-0.1.0-any.tar.gz"

echo "==> Verifying with the platform verifier"
(cd "$repository_root" && node core/dist/cli/verify-module-package.js "$archive" \
  --sha256-file "$archive.sha256" --extract-to "$work/verified")

echo "==> Checking the package's own description"
node --input-type=module - "$work/verified" "$version" "$repository_root" "$work" "$release" <<'EOF'
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const [verified, version, repositoryRoot, work, release] = process.argv.slice(2);
const read = (file) => readFileSync(path.join(verified, file), "utf8");
const metadata = JSON.parse(read("ekklesia.package.json"));
const failures = [];
const incorporates = metadata.incorporates ?? {};
for (const name of ["@ekklesia/contracts", "@ekklesia/module-database", "@ekklesia/module-sdk"]) {
  if (incorporates[name] !== version) failures.push(`incorporates ${name}@${incorporates[name]}`);
}
const packager = metadata.provenance?.packager ?? {};
if (packager.name !== "@ekklesia/module-pack" || packager.version !== version) {
  failures.push(`packed by ${packager.name}@${packager.version}, not the release's module-pack`);
}
if (metadata.runtime?.node !== ">=24.11.0 <25") failures.push("runtime.node is not engines.node");
if (metadata.transitional !== undefined) failures.push("records transitional database facts");
const notices = read("THIRD_PARTY_NOTICES");
if (notices.includes("@ekklesia/")) failures.push("credits Ekklesia as third-party");
// The UI bundle holds one React, the module's own.
const reacts = notices.split("\n").filter((line) => /^react \d/u.test(line));
if (reacts.length !== 1) failures.push(`credits ${reacts.length} copies of react`);
for (const entry of readdirSync(verified, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue;
  const text = readFileSync(path.join(entry.parentPath, entry.name), "latin1");
  for (const local of [repositoryRoot, work, release]) {
    if (text.includes(local)) failures.push(`${entry.name} names a local path`);
  }
  if (/drizzle-orm/u.test(text) && entry.name.endsWith(".js")) failures.push(`${entry.name} bundles Drizzle`);
  // A file: install directory's name keeps the path pnpm installed it from: only the fixed one.
  for (const match of text.matchAll(/@file\+([^/"'\s]*)/gu)) {
    if (!match[1]?.startsWith("..+release+")) failures.push(`${entry.name} names an install path`);
  }
}
if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log(`incorporates ${JSON.stringify(incorporates)}`);
EOF

# A module that uses Drizzle, as the module guide writes one: the template's own schema entrypoint and
# tables, which import nothing from Ekklesia but `@ekklesia/module-database/drizzle`, its migrations,
# and its Drizzle Kit configuration and command. Only the package file is written here.
echo "==> Installing a Drizzle module's schema from the release tarballs"
schema_module="$work/standalone-drizzle"
template="$repository_root/templates/module"
mkdir -p "$schema_module/src"
cp -R "$template/src/schema" "$schema_module/src/schema"
cp -R "$template/drizzle" "$template/drizzle.config.ts" "$schema_module/"
cp "$work/pnpm-workspace.yaml" "$schema_module/pnpm-workspace.yaml"
node --input-type=module - "$template/package.json" "$schema_module" "$version" <<'EOF'
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const [templatePackage, directory, version] = process.argv.slice(2);
const template = JSON.parse(readFileSync(templatePackage, "utf8"));
const write = (file, value) =>
  writeFileSync(path.join(directory, file), `${JSON.stringify(value, null, 2)}\n`);
write("package.json", {
  name: "@ekklesia-fixtures/standalone-drizzle",
  version: "0.1.0",
  private: true,
  type: "module",
  scripts: { "migration:generate": template.scripts["migration:generate"] },
  dependencies: {
    "@ekklesia/module-database": version,
    "drizzle-orm": template.dependencies["drizzle-orm"],
  },
  devDependencies: {
    "@ekklesia/typescript-config": version,
    "@types/node": template.devDependencies["@types/node"],
    "drizzle-kit": template.devDependencies["drizzle-kit"],
    typescript: template.devDependencies.typescript,
  },
});
write("tsconfig.json", {
  extends: "@ekklesia/typescript-config/node.json",
  compilerOptions: { declaration: true, outDir: "dist", rootDir: "src" },
  include: ["src/**/*.ts"],
});
EOF
(cd "$schema_module" && pnpm install --prefer-offline --store-dir "$store" --reporter=append-only >"$work/drizzle.log" 2>&1) ||
  { tail -40 "$work/drizzle.log" >&2; fail "install of the Drizzle module"; }

echo "==> Building its schema entrypoint's declarations"
(cd "$schema_module" && ./node_modules/.bin/tsc --project tsconfig.json) >"$work/drizzle.log" 2>&1 ||
  { tail -40 "$work/drizzle.log" >&2; fail "the schema entrypoint's declaration build"; }

echo "==> Generating a migration for a new table"
cat >>"$schema_module/src/schema/tables.ts" <<'EOF'

export const proofs = moduleTable("proofs", { id: uuid("id").primaryKey() });
EOF
(cd "$schema_module" && pnpm run migration:generate --name=proof) >"$work/drizzle.log" 2>&1 ||
  { tail -40 "$work/drizzle.log" >&2; fail "migration:generate"; }
generated=("$schema_module"/drizzle/*_proof.sql)
[[ "${#generated[@]}" -eq 1 && -f "${generated[0]}" ]] ||
  { tail -40 "$work/drizzle.log" >&2; fail "migration:generate wrote no migration"; }
grep -q 'CREATE TABLE "example_proofs"' "${generated[0]}" || fail "the generated migration does not create the new table"

echo "Standalone consumer proof passed for package train $version."
