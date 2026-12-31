# Module development

An Ekklesia module is an independently versioned, first-class product. It owns its domain behavior,
data declarations, permissions, capabilities, HTTP routes, migrations — and, as of
[ADR 0021](../architecture/decisions/0021-modules-as-hostable-products.md), its own UI.

It does **not** own the application that contains it. Authentication, authorization enforcement,
platform context, the application shell, top-level routing, navigation, the global theme and
design-token contract, error boundaries, and trusted-origin/CORS policy are Core's and the host
application's. A module consumes those; it never redefines or bypasses them.

> **What exists today:** you can author independently optional primary and full-viewport display UI
> roles in React, build their declared artifacts, have Core validate and publish them, and have
> Ekklesia mount each in its proper browser surface. The primary shell has flat configurable
> navigation; the display shell has no Dashboard chrome. A finished design system, display
> inventory/management, public/device identity, and the standalone host do not exist. See
> [Declaring UI entrypoints](#declaring-ui-entrypoints),
> [How Ekklesia publishes your artifact](#how-ekklesia-publishes-your-artifact), and
> [What actually mounts your UI](#what-actually-mounts-your-ui).

> **Before you publish or install a module:** modules are trusted compiled backend code. Your
> module runs arbitrary JavaScript inside the API process and shares its PostgreSQL role, and
> nothing in this guide — manifests, permission declarations, typed facades, route validation,
> frozen contexts — isolates it. An operator installing your module is deploying trusted server
> code. See [Security model and deployment trust boundaries](../development/security.md).

## Required package shape

A module is developed as an ESM workspace package in a checkout's `modules/` directory, and it is
installed, self-contained, into an installation's module storage
([An installed module is self-contained](#an-installed-module-is-self-contained)). In a checkout,
each immediate child of `modules/` must be an ESM workspace package with a unique package name, a
strict semantic version, and the module layer marker:

```text
modules/example/
├── drizzle/                  # when the module has migration history
│   ├── 0000_initial.sql
│   └── meta/
│       ├── 0000_snapshot.json
│       ├── _ekklesia.json
│       └── _journal.json
├── dist/schema/index.js  # when the module owns tables
├── dist/server/index.js
├── dist/ui/index.js      # when the module declares primary UI
├── dist/display/index.js # when the module declares a display
├── drizzle.config.ts     # when generating migrations
├── ekklesia.module.json
├── package.json
├── src/schema/index.ts   # when the module owns tables
├── src/schema/tables.ts  # pure Drizzle declarations used by Drizzle Kit
├── src/server/index.ts
├── src/ui/index.tsx      # fixed primary-UI build source, when declared
└── src/display/index.tsx # fixed display build source, when declared
```

The schema and migration paths are optional. A tableless module omits `entrypoints.schema`; a
module with no migration history omits `entrypoints.migrations` and needs no placeholder files.

```json
{
  "type": "module",
  "ekklesia": {
    "layer": "module"
  }
}
```

The package version must match the manifest and runtime-definition versions. Inside this
repository, Ekklesia package dependencies use `workspace:` ranges and supported public package
entrypoints. A module in its own repository depends on the published packages instead
([Developing a module in its own repository](#developing-a-module-in-its-own-repository)).

### Developing a module in its own repository

> **Status:** the packages are published by release
> ([ADR 0053](../architecture/decisions/0053-standalone-module-development-packages.md),
> [Releases and the public package train](../development/releases.md)). The first published train
> is 0.2.0, the platform release after 0.1.2.

A module does not need an Ekklesia checkout. Do not clone Ekklesia and put your module in its
`modules/` directory: your module is its own repository, and it depends on Ekklesia's
module-development packages like any other npm packages.

The packages are **publicly readable**
([ADR 0054](../architecture/decisions/0054-public-package-reads-before-launch.md)): installing them
needs no account, no token, and no access to Ekklesia's repository. That is not a public launch, and it
promises no API stability beyond the pre-1.0 SemVer policy. Only Ekklesia's release workflow can publish them. The packages are on the public npm registry (their first publication there is the first release
made on GitHub). Point the `@ekklesia` scope at it in your repository's committed `.npmrc`; that is
all the configuration there is:

```ini
@ekklesia:registry=https://registry.npmjs.org/
```

Then the module builds and packages like any other:

```bash
pnpm install
pnpm build
pnpm exec ekklesia-pack-module --module . --target any --out ../packages \
  --license-file ./LICENSE --source-revision "$(git rev-parse HEAD)"
```

Before 1.0, a minor version may change these APIs (the project's SemVer policy). Pin the train you
build against with ranges in `package.json` and exact versions in your lockfile.

| Package | Where it goes | What it is |
| --- | --- | --- |
| `@ekklesia/module-sdk` | `dependencies` | `defineModuleRuntime`, routes, configuration, storage, realtime, principals |
| `@ekklesia/module-database` | `dependencies` | Module Database ABI v1 types, `sql`, schema metadata; `/drizzle` for Drizzle |
| `@ekklesia/module-ui-sdk` | `dependencies` | `defineModuleUi` and the host context |
| `@ekklesia/design-tokens` | `dependencies` | design-token names and helpers |
| `@ekklesia/ui` | `dependencies` | shared elements; a pre-1.0 API that may still change |
| `react`, `react-dom`, your ORM if any | `dependencies` | your own copies, bundled into your artifacts |
| `@ekklesia/module-ui-build` | `devDependencies` | `ekklesia-build-module-ui` |
| `@ekklesia/module-pack` | `devDependencies`, **exact version** | `ekklesia-pack-module` |
| `@ekklesia/typescript-config` | `devDependencies` | `node.json`, `browser-react.json`, ... |

`@ekklesia/contracts` is not a direct dependency. The packages above install it; never add or
import it yourself, because what it exports is the platform's, not a supported author API.

```json
{
  "name": "@acme/notes",
  "version": "0.1.0",
  "license": "AGPL-3.0-or-later",
  "private": true,
  "type": "module",
  "engines": { "node": ">=24.11.0 <25" },
  "scripts": {
    "build": "tsc --project tsconfig.build.json && ekklesia-build-module-ui"
  },
  "dependencies": {
    "@ekklesia/module-database": "^0.2.17",
    "@ekklesia/module-sdk": "^0.2.17",
    "@ekklesia/module-ui-sdk": "^0.2.17",
    "@ekklesia/ui": "^0.2.17",
    "react": "19.2.8",
    "react-dom": "19.2.8"
  },
  "devDependencies": {
    "@ekklesia/module-pack": "0.2.17",
    "@ekklesia/module-ui-build": "^0.2.17",
    "@ekklesia/typescript-config": "^0.2.17",
    "typescript": "7.0.2"
  }
}
```

- **One coordinated version.** Every Ekklesia module-development package has the same version,
  equal to the Ekklesia release it belongs to, and the platform checks your manifest's
  `compatibility.moduleSdk` against it. Ranges in your `package.json` are fine; your lockfile pins
  exact artifacts, and you install with a frozen lockfile.
- **Pin `@ekklesia/module-pack` exactly** in `package.json`, not only in the lockfile: its version
  decides the package it produces. A module that ships `sharp` needs 0.2.14 or newer to be released (#408).
- **Declare only what you support.** See [Compatibility ranges](#compatibility-ranges).
- **`engines.node` is required.** The packager records your module's supported Node.js range from
  `engines.node` in your `package.json`, and refuses to package without it
  (`MODULE_PACK_RUNTIME_UNKNOWN`). It never looks for a workspace file.
- **No Drizzle unless you use it.** The Module SDK does not install Drizzle. A module that uses the
  Drizzle adapter, `@ekklesia/module-database/drizzle`, adds `drizzle-orm` to its own
  dependencies; it is an optional peer of that adapter only.
- **One React.** `@ekklesia/ui` takes React as a peer, so your bundle contains one React, your own.
  Your UI artifacts still bundle it
  ([ADR 0023](../architecture/decisions/0023-module-ui-build-pipeline.md)).
- **esbuild's install script.** The UI build and the packager use esbuild, which runs an install
  script. With pnpm, allow it in your repository's `pnpm-workspace.yaml`:

  ```yaml
  allowBuilds:
    esbuild: true
  ```
- **Lockfiles name the registry.** pnpm records the registry's tarball URLs in your lockfile. If
  the packages ever move to another registry, change `@ekklesia:registry` and regenerate the
  lockfile; nothing else changes, and the integrity of every package stays the same.
- **TypeScript.** Extend the shared configurations by package name, for example
  `"extends": "@ekklesia/typescript-config/node.json"` for the backend and
  `@ekklesia/typescript-config/browser-react.json` for the UI.

#### Choosing a version

Every Ekklesia release publishes all of these packages with one version. Name that version, or a
range, when you add them; never add them without one.

- **An exact version** installs exactly that release:

  ```bash
  pnpm add @ekklesia/module-sdk@0.2.17
  npm install --save-exact @ekklesia/module-sdk@0.2.17
  ```

  Pin `@ekklesia/module-pack` this way.
- **`next`** is the newest pre-release. pnpm and npm write the version it resolved to into your
  `package.json`, as `^0.2.17`:

  ```bash
  pnpm add @ekklesia/module-sdk@next
  ```
- **A range** such as `^0.2.17` or `>=0.2.17 <0.3.0` selects the newest release inside it,
  pre-releases included, whatever `latest` names. Ekklesia's pre-releases have ordinary numeric
  versions such as `0.2.17`, not semver pre-release suffixes such as `-rc.1`, so a range matches
  them like any other version.
- **`latest`** is the newest full release. Until the first one exists, it names `0.0.0-stage`. That
  is an empty placeholder npm made when the packages were first staged. It is deprecated, and it is
  never a release. Without a version, pnpm installs that placeholder, and npm skips it for the
  newest version that isn't deprecated. Name a version or a range instead.

Every release before 1.0 is a pre-release unless the maintainer releases it otherwise (ADR 0070).
GitHub and the release's signed manifest say which a release is. npm has no such flag, so the
`next` tag carries it, and a pre-release never holds `latest`
([ADR 0108 §7](../architecture/decisions/0108-github-native-releases-and-npm-staged-publishing.md)).
`pnpm test:package-publication` installs a pre-release each of these ways, with npm and with pnpm.

Packaging and verification work exactly as for a module in this repository
([Packaging your module](#packaging-your-module)). The packager recognizes Ekklesia's packages by
their identity, not by where they are installed, so they are recorded under `incorporates` and never
credited as third-party software, wherever they came from.

Ekklesia proves this on every CI run: `pnpm test:package-release` builds the public packages of a
release as one train of tarballs, proves two builds identical, and installs exactly those tarballs
into a module outside the repository (`tests/fixtures/standalone-module`), with no workspace link
and no registry, then typechecks, builds, packages, and verifies it. Those exact artifacts are what
the release publishes ([Releases and the public package train](../development/releases.md)).

### An installed module is self-contained

Ekklesia's image contains no modules
([ADR 0048](../architecture/decisions/0048-generic-image-and-installed-module-storage.md)). An
installation keeps installed modules in its own module storage, the directory `EKKLESIA_MODULES_DIR`
names (`/var/lib/ekklesia/modules` in the production image, the checkout's `modules/` when it is
unset). Discovery reads it only when a process starts. Nothing is hot loaded, and an installed module
is read-only to the platform.

An installed module directory is **self-contained for runtime use**: everything the platform reads
or loads from it, and everything those files import at run time, resolves inside it. You never
assemble that directory by hand. You build your module, and the canonical packager turns it into an
**Ekklesia Module Package v1**
([ADR 0049](../architecture/decisions/0049-module-package-v1.md)): one deterministic archive and its
SHA-256, which an installation verifies and extracts into module storage.

**Copying `dist/` is not an installed module.** Your compiled server code imports
`@ekklesia/module-sdk` and `drizzle-orm` by name, and Node resolves those only from your module's
own directory upwards. The platform's `node_modules` is never on that path, and Ekklesia adds it
through no link, `NODE_PATH`, loader hook, or alias. The packager therefore bundles your backend.

#### Packaging your module

Build your module, then run the packager from your module's directory. It is a development
dependency like `@ekklesia/module-ui-build`, and it takes your module's supported Node.js range from
`engines.node` in its `package.json`:

```bash
pnpm exec ekklesia-pack-module --module . --target any --out ../packages \
  --license-file ./LICENSE \
  --source-revision "$(git rev-parse HEAD)"
```

It writes `<id>-<version>-<target>.tar.gz` and its `.sha256` line, and nothing else anywhere: it never
installs, links, or deploys, so your workspace is left exactly as it was. Never run `pnpm deploy` in
a workspace instead: it rewrites that workspace's install state to production-only.

The archive holds one directory named with your module id:

```text
<id>/
├── package.json            generated: name, version, private, "type": "module", the layer marker
├── ekklesia.module.json    your manifest, byte for byte
├── ekklesia.package.json   package metadata: license, target, runtime, provenance, file digests
├── LICENSE                 your explicitly supplied module license material, byte for byte
├── THIRD_PARTY_NOTICES     licence and notice text of every third-party package bundled
├── dist/server/index.js    your backend entrypoints, bundled
├── dist/schema/index.js
├── dist/chunks/            code your backend entrypoints share
├── dist/ui/ … dist/display/ … dist/contributions/   your browser artifacts, exactly as built
├── drizzle/                your migrations
└── node_modules/           a native target only: native runtime dependencies, as real files
```

- **Bundled backend.** Your server, schema, and jobs entrypoints are bundled with every
  pure-JavaScript dependency they use, the Module SDK, the contracts, and Drizzle included. The only
  imports left are Node.js built-ins. A dependency the bundle cannot resolve fails packaging; nothing
  is left to be found at run time.
- **Never shipped:** `src/`, tests, TypeScript declarations, source maps, development dependencies,
  your development `package.json`, any `workspace:` range, and links of any kind.
- **Browser artifacts must be current.** The packager rebuilds them in memory and refuses an artifact
  on disk that differs, so run your build first.
- **Targets.**
  - **`any`** is for pure-JavaScript modules. A dependency that is native or platform-specific (a
    compiled addon, a package that declares an operating system or CPU, or one that loads a
    per-platform binary such as `sharp`) cannot be in an `any` package, and packaging fails.
  - **`linux-x64-glibc`** is for modules with such a dependency, on Linux, x86-64, and glibc. Pack
    with `--target linux-x64-glibc` on a matching host, after installing your dependencies.
- **What a `linux-x64-glibc` package contains.**
  - **Native packages stay outside the bundle.** Your ordinary JavaScript dependencies are bundled
    as before. Each native package is copied instead, with exactly its production runtime
    dependencies, as real files flat under `node_modules/<name>`.
  - **Only this target's platform packages are copied.** Optional platform packages for other
    systems, development dependencies, declarations, and source maps are left out. Two versions of
    one package, a link inside a native package, or a required dependency for another platform fail
    packaging.
  - **`runtime` is read from the binaries themselves.** It records the Node-API version your addons
    declare (or the exact Node.js ABI of an ABI-specific addon) and the newest glibc symbol version
    any copied binary needs. A native target for a module with no native addon is refused: use
    `any`.
- **A native package fits one environment.** A `linux-x64-glibc` artifact runs only on Linux,
  x86-64, glibc hosts that meet its recorded glibc and Node-API minimums. The verifier checks all of
  that before it loads anything. Other operating systems and CPUs, including ARM, are not supported
  yet.
- **Your module's licence.** Your source `package.json` must contain a non-empty string SPDX
  expression. The packager validates its syntax, rejects `UNLICENSED`, and copies it unchanged to
  the required `ekklesia.package.json.license`. `--license-file` is also required: it names the
  regular file whose exact bytes become the root `LICENSE` payload and inventory entry. The
  packager never searches parent directories, guesses text from the expression, or downloads it.
- **Third-party licences.** `THIRD_PARTY_NOTICES` separately credits every third-party package your
  bundles contain, with its declared licence and the licence and notice files it ships. A dependency
  that declares no licence fails packaging, and so does one that ships no licence text, unless its
  licence's standard text is complete without a copyright line (Apache-2.0, which the packager then
  supplies and says so). The module itself is not added to this notice file. Bundled Ekklesia
  packages remain listed in `ekklesia.package.json` under `incorporates`; one applicable AGPL text
  is sufficient for current official modules. An Ekklesia package is one named `@ekklesia/*` whose
  `package.json` also carries `"ekklesia": { "distribution": "module-development" }`, whether it is
  linked from this repository or installed from a registry; a package with only the name is
  third-party.
- **Reviewed licence supplements.** Some dependencies omit material that redistribution requires.
  For one of those, the packager adds material from a reviewed supplement checked in with it, after
  the package's own material and labelled as such
  ([ADR 0052](../architecture/decisions/0052-reviewed-license-supplements.md)).
  - **Exact match.** A supplement is used only for an exact package name, version, and content
    digest. The digest covers the redistributed files' relative paths and bytes, and is documented in
    `packages/module-pack/src/supplements.ts`. Any mismatch fails.
  - **What it does not do.** A supplement never changes the licence the package declares. The
    supplements cover `@img/sharp-libvips-linux-x64` 1.3.3 and 1.3.4, the libvips binaries that
    `sharp` 0.35.4 and 0.35.5 load; each matches only its own version and digest, and the packager's
    native proof builds with sharp 0.35.5. A supplement identifies and verifies licence and notice
    material only. Source availability for copyleft native code is a separate requirement, met by a
    corresponding-source artifact
    ([Distributing a native package publicly](#distributing-a-native-package-publicly)).
- **Deterministic.** The same packager version and the same built inputs produce the same archive,
  byte for byte, wherever the checkout is.

**Database ABI v1 is the current path.** A module that declares `"database": { "abi": 1 }` keeps
Drizzle and its exact version inside its own bundle as an implementation detail. Its package omits
`transitional.databaseRuntime`; Core validates the module's plain schema metadata and never compares
the bundled Drizzle version with its own. The canonical template demonstrates this path with
`@ekklesia/module-database/drizzle`.

A manifest-v8 module that omits `database` remains on the temporary legacy facade. Only that legacy
package records bundled Drizzle under `transitional.databaseRuntime`, and the verifier continues to
require exact agreement with Core. The legacy facade has not been removed.

#### Verifying a package

`node core/dist/cli/verify-module-package.js <archive> --sha256-file <archive>.sha256`, run from an
Ekklesia installation (`/opt/ekklesia` in the image), checks a package against that platform without
installing it. Pass `--extract-to <new directory>` to receive the verified module directory. The
modules and capabilities your module requires aren't looked for: they are checked once it is
installed, with the modules it is installed with (`validate-modules.js`).
[deploy/README.md](../../deploy/README.md#installed-modules) shows the supported hardened container
invocation; use it rather than inventing mount flags. Backend verification executes package code.
Its container is therefore the isolation boundary: general `/tmp` remains `noexec`, while a narrow,
bounded, ephemeral verifier scratch tmpfs permits execution so native addons can load.

The repository's boundary checks (`pnpm boundaries`) prove only source modules in a workspace. An
installed package normally has no source, so the platform cannot check it the same way. Your
module's own CI is where its boundary rules, its production dependencies, and its behaviour inside
Ekklesia are proven ([ADR 0047](../architecture/decisions/0047-module-ci-harness.md)).

#### Distributing a native package publicly

Building and testing a native package needs nothing beyond the packager. **Distributing it
publicly** does, when it redistributes native code under the GNU LGPL, the MPL, or a similar licence
with source obligations
([ADR 0055](../architecture/decisions/0055-corresponding-source-artifacts.md)).

- **Covered dependencies.** A native dependency is covered when its declared licence, or any
  component its reviewed supplement records inside it, carries source obligations. libvips is one:
  it declares `LGPL-3.0-or-later`, and cairo and several Rust crates inside it are under the MPL.
- **The policy.** A package with covered dependencies may be distributed publicly only together with
  a corresponding-source artifact. The artifact holds the exact source, patches, build definitions,
  and rebuild and relink instructions for those dependencies, as bytes rather than links. If the
  artifact cannot be produced and verified, the package is not approved for public distribution.
  This is Ekklesia's project compliance policy, not legal advice or certification. A package that
  passes the gate meets Ekklesia's redistribution policy, and nothing more is claimed.
- **Source recipes.** For each covered dependency version, a reviewed recipe is checked in beside
  the supplements, under `packages/module-pack/corresponding-sources/<package>/<version>/`. It holds
  `recipe.json` and its documents, notably `BUILDING.md`. The recipe names the exact package (name,
  version, content digest) and the exact supplement it was prepared with. It lists every component
  with its role (`compiled`, `build-input`, or `build-definition`), licence, licence material, and
  relationship to the binary. Every source file and patch is recorded by origin, size, and SHA-256,
  and every exclusion has a reason. Like supplements, recipes are reviewed data, and the mechanism
  knows no particular library.
- **Kept copies.** An address can stop serving the file that was recorded, for example when a project
  moves a tag. The recorded size and SHA-256 stay, because they name what the binary was built from.
  The file itself is then kept beside the recipe, as `kept/<its SHA-256>`, and acquisition takes it
  from there. Its `origin` then names the exact commit. A copy is accepted only of a file the recipe
  records, with exactly its bytes. Keep one only when its licence allows passing it on.

Releasing a native package publicly takes three steps after packaging:

```bash
# 1. Acquisition: the only step that uses the network. It fetches each recorded file once into a
#    cache keyed by SHA-256, refusing any response that differs from the recipe. A file kept beside
#    the recipe is not fetched.
pnpm exec ekklesia-corresponding-source acquire --package ../packages/<id>-<version>-linux-x64-glibc.tar.gz \
  --cache ~/.cache/ekklesia/corresponding-sources

# 2. Construction: offline. Every byte is verified against the recipe before anything is written.
pnpm exec ekklesia-corresponding-source build --package ../packages/<id>-<version>-linux-x64-glibc.tar.gz \
  --cache ~/.cache/ekklesia/corresponding-sources --out ../packages

# 3. The public-distribution gate. Exit status 0 means approved.
pnpm exec ekklesia-corresponding-source verify --package ../packages/<id>-<version>-linux-x64-glibc.tar.gz \
  --source ../packages/<id>-<version>-linux-x64-glibc-corresponding-source.tar.gz \
  --metadata ../packages/<id>-<version>-linux-x64-glibc.redistribution.json
```

Construction writes four sibling release artifacts beside the package. The source archive never goes
inside the Module Package, and `THIRD_PARTY_NOTICES` is unchanged.

```text
<id>-<version>-linux-x64-glibc.tar.gz                           the Module Package (packager)
<id>-<version>-linux-x64-glibc.tar.gz.sha256
<id>-<version>-linux-x64-glibc-corresponding-source.tar.gz      the corresponding source
<id>-<version>-linux-x64-glibc-corresponding-source.tar.gz.sha256
<id>-<version>-linux-x64-glibc.redistribution.json              binary ↔ source, by digest
<id>-<version>-linux-x64-glibc.source-notice.txt                the release notice
```

- **The source archive** is deterministic: sorted entries, fixed modes, ownership, and timestamps,
  and no machine-specific path. The same package and recipe produce the same bytes in any directory.
  - `corresponding-source.json` records every file with its SHA-256, and `SHA256SUMS` repeats them.
  - Each covered dependency has its own `dependencies/<package>/<version>/` directory, with
    `BUILDING.md`, the recipe, `PROVENANCE.md`, the supplement, and `sources/` and `patches/`.
- **The redistribution metadata** answers "which exact source corresponds to this exact binary?"
  from digests. It records:
  - the package file and its SHA-256, the module identity, and the target;
  - each covered dependency's version and content digest, and the supplement and recipe it was
    assembled from;
  - the source archive's file name and SHA-256, and the SHA-256 of its manifest.
- **The release notice** must be shown alongside the binary wherever it is offered. It states that
  the release includes third-party software under licences including the GNU LGPL and the MPL, and
  that corresponding source and build and relink materials for the covered native dependencies are
  in the accompanying artifact. It names that artifact by its exact file name and SHA-256.
- **Fail-closed.** The gate refuses a package when:
  - a covered dependency has no recipe, or a recipe or supplement does not match its exact bytes;
  - the source archive is missing, non-canonical, or differs from its manifest;
  - the archive holds a file the manifest does not record, or a generated file names a local path;
  - the metadata or the notice does not name these exact files.

  It also refuses bundled (not copied) copyleft code, which this mechanism does not cover. A package
  with no covered native code is approved without an artifact.
- **Retention.** Keep a release's source artifact for as long as its binary release is distributed
  or supported. Never delete one automatically while the binary remains available. Never replace its
  bytes under the same name. A correction is a new release, or an explicitly versioned compliance
  artifact.

A first-party module makes and publishes all of these with one release workflow
([Releasing a module](releasing.md)).

**Available today:** a recipe for `@img/sharp-libvips-linux-x64` 1.3.4, used by sharp 0.35.5. Its
artifact is about 200 MB: 27 library archives, 5 patches, 353 Rust crates, and the Rust standard
library source of the recorded toolchain. Following its `BUILDING.md` rebuilds
`libvips-cpp.so.8.18.7` from that source alone. libvips 1.3.3 (sharp 0.35.4) has a supplement but no
recipe, so a package with it builds and tests as before but is not approved for public distribution.
`pnpm test:corresponding-source` runs the whole proof for the native proof module: acquisition into a
verified cache, two byte-identical builds, the gate, and sharp running from the package.

**Adding a native dependency** follows the same path as libvips:
- curate and review its supplement (ADR 0052);
- curate and review its source recipe and `BUILDING.md`, recording every source input the
  dependency's build fetches;
- never record a source by a tag that its project moves. libimagequant, inside sharp's libvips, gives
  every release the version 2.4.1 and moves the tag `v2.4.1`. For each new sharp or libvips version, find
  the commit that tag named when the binary was built, record that commit, and keep the file;
- prove both with the native packaging tests and `pnpm test:corresponding-source`.

### License

Ekklesia is licensed under the GNU Affero General Public License, version 3 or (at your option) any
later version, `AGPL-3.0-or-later` ([LICENSE](../../LICENSE)), and official Ekklesia modules use the
same license. Declare it in your module's development `package.json`
(`"license": "AGPL-3.0-or-later"`), as the module template does.

A Module Package v1 records that validated expression in its required
`ekklesia.package.json.license` and contains the exact explicitly supplied bytes at `LICENSE`
([ADR 0051](../architecture/decisions/0051-module-package-license-material.md)). The generated
runtime `package.json` is not authoritative for licensing. `THIRD_PARTY_NOTICES` remains only for
redistributed third-party dependencies, while bundled Ekklesia components remain represented by
`incorporates`. This strict-reader addition keeps `packageFormat` at `1`; older pre-0051 artifacts
without the field and payload fail closed.

### Removing a module keeps its data

Removing your module's directory from module storage is not deleting its data:

- your tables and rows, buckets and objects stay;
- the platform keeps its enablement decision, your configuration, its Dashboard placement, and
  permission grants;
- your applied migration history stays, and the migration plan reports it as retained history for
  a module that is not installed.

Reinstalled with the same module id, your module finds all of it again. Its history is validated
strictly again, so a reinstalled package must still contain every migration that was ever applied,
unchanged. Never delete or edit a released migration, and never ship an older version over newer
data. Disabling is different from removing: a disabled module stays installed and is simply not
loaded. Deleting a module's data (purge) does not exist yet.

## Canonical manifest

`ekklesia.module.json` is inert and authoritative, so Core can validate every installed module
without executing module code:

```json
{
  "manifestVersion": 12,
  "id": "calendar",
  "name": "Calendar",
  "version": "0.1.0",
  "compatibility": {
    "platform": ">=0.2.17 <0.3.0",
    "moduleSdk": ">=0.2.17 <0.3.0"
  },
  "dependencies": {
    "modules": {
      "required": {
        "people": "^0.1.0"
      }
    },
    "capabilities": {
      "required": {
        "people.records": "^2.0.0"
      },
      "optional": {
        "media.items": ">=1.1.0 <2.0.0"
      }
    }
  },
  "capabilities": [
    {
      "id": "calendar.events",
      "version": "1.0.0"
    }
  ],
  "permissions": [
    {
      "id": "calendar.events.read",
      "label": "Events",
      "access": "read",
      "baseline": "restricted",
      "description": "Read calendar events.",
      "protection": "internal"
    },
    {
      "id": "calendar.events.write",
      "label": "Events",
      "access": "write",
      "implies": ["calendar.events.read"],
      "baseline": "restricted",
      "description": "Create and change calendar events.",
      "protection": "internal"
    },
    {
      "id": "calendar.display.view",
      "label": "Display",
      "access": "read",
      "baseline": "authenticated",
      "description": "View the calendar display.",
      "protection": "internal"
    }
  ],
  "storage": {
    "buckets": [
      {
        "id": "assets",
        "description": "Private event assets owned by Calendar.",
        "protection": "internal"
      }
    ]
  },
  "contributions": [
    {
      "id": "calendar.signage-slide",
      "version": "1.0.0",
      "capability": "signage.slide-renderer",
      "capabilityRange": "^1.0.0",
      "artifact": "./dist/contributions/signage-slide/index.js",
      "description": "Renders an upcoming-events slide for a signage timeline."
    }
  ],
  "externalConnections": [
    {
      "id": "maps",
      "name": "OpenStreetMap",
      "purpose": "Shows where an event is."
    }
  ],
  "dataReadableBy": [],
  "content": [
    {
      "id": "events",
      "name": "Events and their descriptions",
      "where": "Calendar → Events",
      "notFor": "Health, prayer requests, or anything else that isn't meant for everyone"
    }
  ],
  "navigation": {
    "icon": "calendar",
    "pages": [
      { "id": "events", "label": "Events", "path": "events" },
      { "id": "rooms", "label": "Rooms", "path": "rooms" }
    ]
  },
  "entrypoints": {
    "server": "./dist/server/index.js",
    "schema": "./dist/schema/index.js",
    "migrations": "./drizzle",
    "ui": "./dist/ui/index.js",
    "display": {
      "artifact": "./dist/display/index.js",
      "permission": "calendar.display.view"
    }
  }
}
```

Module, capability, and permission identifiers are lowercase and namespaced. A module with a
Dashboard UI is addressed at `/<module-id>` — `/calendar` for this one
([ADR 0057](../architecture/decisions/0057-dashboard-urls-are-host-owned-routes.md)) — in the same
top-level URL space as the platform's own pages, so a few ids are **reserved** and Core refuses a
module that declares one (`MODULE_ID_RESERVED`, reported by discovery, `pnpm modules:validate`, and
package verification): `account`, `api`, `assets`, `display`, and `settings` at the top level;
`access`, `accounts`, `branding`, `discover`, `displays`, `general`, `navigation`, and `system`, the
platform's own Settings sections (`access` and `accounts` reserved by
[ADR 0097](../architecture/decisions/0097-settings-accounts-and-access.md) before their pages ship;
`general` kept since its page joined Branding, [ADR 0129](../architecture/decisions/0129-settings-general-joins-branding.md));
and `setup`, the platform's own display page.
The same refusal covers `ekklesia`, `ekklesia-core`, and any id beginning `ekklesia-core-`: a module's
table prefix comes from its id, and those would overlap the platform's own tables (`ekklesia_core_…`).
An id such as `ekklesia-calendar` is fine. Your
module id is a **stable URL identifier**: if your module declares `configuration`, its settings live at
`/settings/<module-id>` — `/settings/calendar` for this one — as a first-class Settings destination,
visible to whoever holds `core.modules.configuration.manage`
([ADR 0061](../architecture/decisions/0061-settings-hierarchy-and-module-settings-routes.md)).
Module lifecycle — installing, turning on and off, updating — is the platform's Settings → Discover, not
yours to build. Do not build a second settings system inside your module; link to your Settings page
instead, through `context.navigation.settings` (see [Module navigation](#module-navigation)), which
brings the person back to exactly the page they left. A provided capability
has its own exact semantic version because its public contract can evolve independently from the
module release. Capability dependencies use semantic-version ranges. Optional means the provider
may be absent; if it is installed, its capability version must be compatible.

`manifestVersion` (`packages/contracts/src/module-manifest.ts`) is required and selects exactly one
strict schema: **12**, the current version and what a new module declares, or **11**, **10**, **9** or **8**,
which stay accepted so released modules keep working unchanged
([ADR 0063](../architecture/decisions/0063-module-navigation-contract-manifest-v9.md)). Version 12
is version 11 plus what your module knows about people
([Manifest version 12](#manifest-version-12-what-your-module-knows-about-people)). Version 11
is version 10 plus the additions described in
[Manifest version 11](#manifest-version-11-rows-outside-services-and-going-back). Version 10
classifies every permission and bucket and adds the declarations described in
[Manifest version 10](#manifest-version-10-permissions-accounts-and-audit). Version 9 is
version 8 plus the optional `navigation` field; a version 8 manifest that names `navigation` is
refused, never read as version 9. To adopt navigation, change `8` to `9` and add the field — nothing
else changes. Version 7 and every other version fail validation outright; there is no compatibility
adapter or automatic migration, and already-built version 7 packages must be rebuilt. Version 7
added the optional `contributions` array
([ADR 0041](../architecture/decisions/0041-module-browser-contributions.md)), and every browser
artifact remains independently optional
([ADR 0033](../architecture/decisions/0033-display-kiosk-host-contract.md)).
Each `permissions` entry is a complete declaration, not a bare identifier string: `id` (must begin
with `<module-id>.`, exactly like a capability id), `baseline` (`public`, `authenticated`, or
`restricted` — see [Authorization](../development/authorization.md#permission-registry) for what
each baseline means to the evaluator), and a required, non-blank `description` up to 240 characters
for operators and audit review only — Core's authorization layer never reads or interprets it.
Declaring a permission here is necessary but not sufficient for it to be enforceable: the manifest
only proves the declaration is well-formed and namespaced correctly, and does not itself register
anything with Core's authorization registry (see
[Authorization](../development/authorization.md#module-permission-composition) for how Core composes
every discovered module's declarations, alongside its own, into the one platform permission
registry). A duplicate permission id within one manifest, or a permission id outside the module's
own namespace, fails validation the same way a duplicate or misnamed capability id does.

`apps/api` composes this registry once, at startup, from every module installed at that time (see
[Authorization](../development/authorization.md#api-startup-discovery-composition-and-enforcement));
installing, removing, or editing a module's manifest takes effect only on the next API restart, not
while it is running. Once installed and discovered, a module's declared permission is enforceable
and grantable through exactly the same mechanism as any Core-owned permission — the same
`requirePermission` middleware and the same `/api/v1/grants` explicit-grant HTTP API a platform
owner (or anyone they delegate `core.authorization.grants.manage` to) already uses. Mounting a
module's own HTTP routes ([HTTP routes](#http-routes)) and creating relationship-derived grants from a
module's own business logic ([Relationship grants](#relationship-grants)) are described below; this
section only makes a declared permission *usable* through Core's existing, generic surface.

### Manifest version 12: what your module knows about people

**Manifest version 12** is version 11 with what your module knows about people, and what it does with it
([ADR 0156](../architecture/decisions/0156-modules-say-what-they-know-about-people.md)). Core reads it from
**0.2.17**. Nothing else about version 11 changes.

**Most modules add one line.** `content` is required: where people can appear in what users write or upload.
Use `[]` when they can't.

| Field of `content[]` | Meaning |
| --- | --- |
| `id`, `name` | What it is, such as "Slides and their pictures" |
| `where` | Where in the Dashboard. When a person asks what the church has about them, somebody looks there |
| `notFor` | What it isn't for. It is shown to whoever writes there |

To move from version 11: take the `@ekklesia/*` packages of 0.2.17 or newer, change `11` to `12`, start both
ranges at `0.2.17`, and add `content`. If your module keeps a record about a person, it needs `data` too.
**A module whose `data` names a kind can't be installed yet** (`MODULE_INFORMATION_UNAVAILABLE`): nothing encrypts
such information or records who opens it yet.

#### `data`: a module that keeps records about people

```json
{
  "kinds": [
    {
      "id": "contact-details",
      "name": "Contact details",
      "dataClass": "personal",
      "purpose": "So that the church can reach you",
      "optional": true,
      "readPermission": "people.contact.view",
      "recordClass": "person"
    }
  ],
  "tasks": [
    {
      "id": "see-contact-details",
      "name": "See contact details",
      "kinds": ["contact-details"],
      "effect": "show"
    }
  ],
  "subjects": [{ "type": "person", "is": "person-in-people" }],
  "recordClasses": [
    {
      "id": "person",
      "description": "What the church knows about somebody.",
      "basis": "operational",
      "subjects": "single",
      "children": false,
      "deletionMode": "shred",
      "tables": [
        {
          "table": "people_person",
          "recordIdColumn": "id",
          "about": [{ "subject": "person", "column": "id", "kind": "contact-details" }],
          "columns": [{ "column": "language", "kind": "contact-details", "name": "Language" }]
        }
      ]
    }
  ],
  "aboutNobody": ["people_setting"],
  "fields": [
    {
      "id": "person.phone",
      "name": "Phone number",
      "kind": "contact-details",
      "keyScope": "subject:person",
      "equalityLookup": true,
      "storedIn": [{ "table": "people_person", "column": "phone", "tokenColumn": "phone_token" }]
    }
  ]
}
```

- **A kind** is one sort of information about people. It is what a permission allows, what a person reads in their
  history, and what decides the period. It needn't be a field: who is on a team is a kind too. What needs another
  permission, class, or period is another kind. **Its id, its class and its record class stay for good** once something
  was stored or recorded: another class is another kind, with an upgrade step that moves the values.
  **`"recordedLike": "sensitive"`** on a `personal` kind keeps the history of who opened it as long as for `sensitive`
  information, and redacted for whoever reads the audit. It changes nothing else. Contact details of adults, and who
  serves, need it (ADR 0162 §3). It stays for good too, and a copy of such a kind has it as well.
- **A task** is what you open it for, with exactly one `effect`: `show` to somebody, `use` inside the software, give to
  another `module`, `export`, `print`, or send to a `{ "service": "<externalConnections id>" }`. It gives no
  permission. `device` is refused until its design is accepted.
- **A subject** is whom a record can be about: a person People knows, an `own-person` that only your module knows, or a
  `group`, which is never a person by itself. A group can name the `memberField` in which a person's record says
  which one they belong to.
- **A record class** has one period and one end, and lists its tables. Its `basis` is why it is kept: `operational`,
  `consent`, `legal` or `safeguarding`. With the last two, and wherever it holds `safeguarding` information, it has to
  say for how long, as `"retention": { "defaultDays": 3650 }`. For each table, say whom a row is
  `about`, or which record it is `partOf`. `columns` are the readable ones that say something about the person:
  ids, links, times, states, and numbers that queries need. A readable name, text, or address is a field with an
  exception.
- **Every other table of your module** goes in `aboutNobody`, so that a forgotten one stops you, and isn't found out when
  somebody asks for their information.
- **A field** is a column that Ekklesia encrypts. Its kind says its class and its permission, and the map says the
  record's id and whose it is. Only where a row names two subjects of the key's type, `keyOf` says whose key it is.
- **`"search": true`** lets Core's own search open a field in memory. It is for `personal` information under a person's
  key, in one column, and a task has to name everything a hit says: the field's kind and those of `about`.
- **`passesOn`** lists kinds of other modules that your answers can hold, as `people:name`. A copy that you store is a kind
  of your own, with `copyOf`, and never has a lower class than the original.
- **`encryptionExceptions`** asks for a field to be stored readable. An administrator decides.
- **`upgradeSteps`** are the steps that open and seal stored values again after an update.

**A link that says something sensitive by itself never stands readable.** "Is in the recovery group" says it all without
any text. So where the kind of `about` is `sensitive` or `safeguarding`, it names a `field` in place of a `column`:

```json
{
  "table": "care_member",
  "recordIdColumn": "id",
  "about": [{ "subject": "person", "field": "member.person", "kind": "recovery-group" }]
}
```

- The field has the same kind, stands in the same table, and has `equalityLookup`. Your module finds its rows by the token.
- All links of the record class are then sealed and have that one kind, and nothing in it has a lower class. What may stand
  readable goes into another record class.
- A task that names another kind of this record class names the link's kind too, because whoever opens a note there
  also learns that the person is in the group.
- Nothing in it is searched, and no exception exists for the link.

**Outside services** say more in version 12. A task that sends and what the service `receives` must agree, and a service
that receives a kind says its `countries` and how long it `keeps` it, or `"unknown"`.

| Field of `externalConnections[]` | Meaning |
| --- | --- |
| `receives` | The kinds it gets, your own or passed on. `[]` when it gets nothing about a person |
| `alsoLearns` | What it learns besides, such as "When somebody opens the message" |
| `countries` | Two-letter codes, or `"unknown"` |
| `keeps` | How long, such as "30 days", or `"unknown"` |
| `optional` | Whether your module works without it |

**Refused until they are built:** files about people (`files`, and a `kind` on a storage bucket), records about
children, and `device`.

**The map has to fit your migrations.** The packager and every installation compare what `data` says with the tables of
your newest migration, from its drizzle snapshot and without a database. A church isn't offered a version that fails here.

| Refused with | When |
| --- | --- |
| `MODULE_DATA_TABLE_UNACCOUNTED` | A table is neither on the map nor in `aboutNobody` |
| `MODULE_DATA_TABLE_MISSING`, `MODULE_DATA_COLUMN_MISSING` | The manifest names one that no migration makes |
| `MODULE_DATA_COLUMN_NOT_TEXT` | A field's column, or its token's, isn't `text` |
| `MODULE_DATA_RECORD_ID_NOT_UNIQUE` | `recordIdColumn` is neither the primary key nor both unique by itself and `NOT NULL` |
| `MODULE_DATA_MAP_LEAVES_OUT` | An update drops a table or a column from the map that is still in the database, also when it now says that the table is about nobody. Keep it on the map, or remove it with a migration |

The last one needs the version before. Give the packager the manifest of your last release, and you learn it before a church
does: `--previous-manifest last-release/ekklesia.module.json`.

**Kinds of other modules are compared with what those modules declare,** wherever the two are together: before a church is
offered your version or theirs, and at each start. Your package's own checks can't do it, because the other module isn't
there. An optional module that a church doesn't have is compared once it wants to install it.

| Refused with | When |
| --- | --- |
| `MODULE_KIND_MISSING` | The other module has no such kind. If an earlier version of it doesn't, ask for a later one in `dependencies.modules` |
| `MODULE_KIND_INCOMPATIBLE` | A copy has a lower class than its original |

**What a church reads before it installs your module.** The Dashboard shows what you say here in your own words, so
write names and purposes for somebody who has never seen your code:

- your kinds with their purpose, how long you keep them, and whether they are sensitive;
- your services with what each one gets, where it is, and how long it keeps it;
- where people can appear in what users write.

The tasks, what is searched, what stands readable and the tables about nobody are behind "More about people".

**An update can't change any of it quietly.** What is new, changed or gone comes first and is marked, and whoever agrees
is recorded with it. If you let another permission read a kind, the Dashboard says how many people have that permission. A new
kind, another purpose, a service that gets something else or is another one, and a kind or such a service that is gone also
ask the church to change its privacy notice first. Another module isn't a recipient, so `passesOn` alone doesn't.

`content`, `data` and `externalConnections` together are at most 64 KiB as JSON.

**What loading means today.** Core checks and keeps all of this. No call opens protected information yet, so declaring a
kind opens nothing. Each rule is refused with a stable code from `MODULE_DATA_ISSUE_CODES`, and with the place in the
manifest.

### Manifest version 11: rows, outside services, and going back

**Manifest version 11** is version 10 with four fields, all **required**, so that you have decided each
one. Nothing else about version 10 changes: everything under
[Manifest version 10](#manifest-version-10-permissions-accounts-and-audit) holds for version 11 too.
Core reads it from **0.2.15**, so its platform range starts there
([Compatibility ranges](#compatibility-ranges)).

| Field | Meaning | Decided by |
| --- | --- | --- |
| `permissions[].label` | The permission's row in the matrix a role is edited as: a short name in plain words, 1 to 24 characters, such as "Events" | [ADR 0128](../architecture/decisions/0128-roles-as-a-read-write-permission-matrix.md) §2 |
| `permissions[].access` | The box it fills in that row: `read` or `write` | ADR 0128 §2 |
| `externalConnections` | The outside services your module talks to: `{ id, name, purpose }`. The owner reads `name` (up to 40 characters) and `purpose` (one short sentence, up to 80) before installing it. `[]` when it talks to none. | [ADR 0143](../architecture/decisions/0143-modules-are-installed-from-the-dashboard.md) §9 |
| `dataReadableBy` | The exact earlier versions of your module that can go on working with everything this version may have stored. `[]` when you have proven none. | ADR 0143 §7 |

To move from version 10: take the `@ekklesia/*` packages of 0.2.15 or newer, change `10` to `11`, start
both ranges at `0.2.15`, give every permission a `label` and an `access`, and add the two lists.

**Rows.** Permissions with the same `label` form one row, with at most one `read` and one `write`. When
a row has both, the write must name the read in its own `implies`, so that Write always includes Read.
A row may hold only one of them. A permission that is neither the plain reading nor the plain changing
of an area, such as publishing, gets a row of its own. Both fields are presentation only: authorization
never reads them, so changing one never changes what anyone may do.

**Outside services are a statement, never a grant.** Declaring one opens nothing, and Core does not
enforce the list: a service your module uses without declaring it is a defect in your module. Name the
service as people know it, and say what it is used for, not how.

**Name a version in `dataReadableBy` only when a test proves it.** An owner may go back to the version
before when an update without migrations disappoints, and that version then works on the data the newer
one wrote. Having no migration proves nothing: a new value in an old column can break the older version
too. So your integration test must store everything the new version can store, and then run each version
you name on it. The list stays in the manifest from release to release, so the test proves every version
it names each time, or you take that version out.

Each entry is an exact version, never a range, listed once, and earlier than your module's own version.
While `version` is exactly `0.0.0-development`, which a module's `main` states between releases, the
order isn't checked; the release commit states the real version, and there it is.

Each rule is refused with a stable code: `MANIFEST_PERMISSION_ROW_DUPLICATED`,
`MANIFEST_PERMISSION_ROW_WRITE_MUST_IMPLY_READ`, `MANIFEST_EXTERNAL_CONNECTION_DUPLICATED`,
`MANIFEST_DATA_READABLE_BY_DUPLICATED`, and `MANIFEST_DATA_READABLE_BY_NOT_EARLIER`.

**What loading means today.** Core validates and keeps these fields. The Dashboard names your outside
services before an owner installs your module, and marks what an update adds or changes among them. The
matrix, and going back by `dataReadableBy`, arrive with the releases that build them.

### Manifest version 10: permissions, accounts, and audit

Stage 2 adds **manifest version 10**
([implementation plan](../development/stage-2-implementation-plan.md), tasks 3–5). Its contract is
in `@ekklesia/contracts` (`moduleManifestV10Schema`, `parseModuleManifestV10`, and
`safeParseModuleManifestV10`, also exported by `@ekklesia/module-sdk`), and `parseModuleManifest`
reads it beside versions 8 and 9.

**Which Core loads it.** Release 0.2.9 published the contract, but its Core refuses a version 10
module. Core reads version 10 from **0.2.10**, the first release that includes Stage 2 task 5.
Loading is not everything, though: account events, route scopes, scope directories, and relationship
grants all arrived in **0.2.12**, the first release on npm. Start a version 10 module at **0.2.13**
(`"platform": ">=0.2.13 <0.3.0"`): 0.2.12's installer refuses every release, so it can't install a
released module (#390). `moduleSdk` is the oldest Module SDK whose API your code uses; at runtime the
SDK is always the platform's own version, so the platform range decides where the module loads. A
version 10 manifest whose platform range admits anything older is refused
(`MANIFEST_COMPATIBILITY_PLATFORM_PRECEDES_MANIFEST_VERSION`): an older Core would refuse the whole
module, and a refused module stops the platform from starting. See
[Compatibility ranges](#compatibility-ranges).

**What loading means today.** Core reads and keeps every declaration below. Each takes effect with the
Stage 2 task that builds it:

- The permission registry holds each permission's `id`, `baseline`, and `description`, exactly as
  for version 9. `scopes` and `implies` decide access through the permission records and the
  evaluator (ADR 0087, ADR 0090), and a route or handler can check scopes
  ([Scoped routes](#scoped-routes-and-checking-access-in-your-handler), ADR 0094).
  `relationshipGrantable` lets the module create relationship grants of the permission once an
  administrator has accepted it ([Relationship grants](#relationship-grants), ADR 0096). Role
  templates are recorded and not yet acted on.
- The account services arrive as listed below (events, the status lookup, and display names). There
  is no audit service yet.
- **Protected levels are refused.** Discovery refuses a module that declares `sensitive` or
  `safeguarding` on any permission, bucket, or audit action (`MODULE_PROTECTION_LEVEL_UNAVAILABLE`,
  naming the path). That stays true while the platform owner role exists, and in production until
  encryption is activated (Stage 2.5). Declare `public` or `internal` until then.
- A version 8 or 9 module's permissions are **unclassified**. They keep working, including every
  existing grant, and `pnpm modules:validate` and `pnpm doctor` list them, with a declared display
  permission shown as an "unclassified display permission". Classify them by moving to version 10.

What version 10 adds to version 9:

| Field | Meaning | Decided by |
| --- | --- | --- |
| `permissions[].protection` | **Required.** `public`, `internal`, `sensitive`, or `safeguarding`: the most protected content the permission exposes. `sensitive` and `safeguarding` are protected, and need the `restricted` baseline. | [ADR 0078](../architecture/decisions/0078-protected-content-and-emergency-access.md) §1 |
| `permissions[].scopes` | Scope types the permission may be held at. Empty (the default) means unscoped only. | [ADR 0076](../architecture/decisions/0076-roles-grants-and-effective-authorization.md) §2 |
| `permissions[].implies` | Permissions of **this module** that holding this one includes, at the same scope | ADR 0076 §2 |
| `permissions[].relationshipGrantable` | Lets the module create and remove relationship grants of it, once an administrator accepts it. Off by default. | ADR 0076 §4, ADR 0096 |
| `scopeTypes` | The module's own scope types: `{ id, description }`, each id beginning `<module-id>.` | ADR 0076 §2 |
| `roleTemplates` | Starter roles an administrator may install: `{ id, name, description, scopeType?, permissions }` | ADR 0076 §3 |
| `storage.buckets[].protection` | **Required.** The most protected content the bucket may hold | ADR 0078 §7a |
| `account.displayNames` | Requests the per-request display-name resolver. Reading a name still needs the viewer's `core.accounts.display-names.read`. | [ADR 0075](../architecture/decisions/0075-account-contracts-for-modules.md) §2 |
| `account.events` | `{ type, version }` for each account event the module consumes: `core.account.created`, `.identity-changed`, `.deactivated`, `.reactivated`, `.deleted`, each at version 1. Declaring any also provides the status lookup, requires `database: { abi: 1 }`, and obliges the module to bind a reconciler. | ADR 0075 §3–§4, §7 |
| `account.postRegistrationSteps` | `{ id, description, registrationIdentity? }`, in order: the module's own onboarding steps. `registrationIdentity` requests the verified sign-in address once, for that step only, subject to an administrator's approval. | ADR 0075 §6, [ADR 0079](../architecture/decisions/0079-invitations-and-email-first-registration.md) §5 |
| `audit.actions` | `{ id, description, protection, justification?, version?, metadata? }`: the security-audit records the module may submit. `metadata` maps a camelCase key to `identifier`, `enum` (with `values`), `count`, or `boolean`, at most 16 keys, and never free text. | [ADR 0080](../architecture/decisions/0080-security-audit.md) §11 |

**A declaration is a request, never an authorization.** No field can name a holder, a grant, or an
administrator, and unknown fields are refused.

- A role template is only an offer: an administrator decides whether to install it, and who holds it.
- The account declaration exposes no sign-in address, account list, or search.
- An audit action cannot set its source, module, actor, or category. Core binds those when it builds
  the module's audit service, so a module can never record as Core or as another module through the
  API.

Each rule below is refused with a stable code (`MODULE_MANIFEST_ISSUE_CODES`; read one from an issue
with `moduleManifestIssueCode`) and a message saying what to change:

- a protected permission whose baseline is not `restricted`;
- `implies` naming a permission outside the module, or one it does not declare, or forming a cycle;
- `implies` pointing to a **more** protected permission, directly or part-way along a chain;
- `implies` pointing to a permission that does not accept every scope type of the implying one,
  because an implication carries its scope;
- a scope type in the module's namespace that `scopeTypes` does not declare, or one owned by another
  module that `dependencies.modules` does not name;
- a scope type, role template, or `scopes` or `implies` entry declared twice;
- a role template outside the module's namespace, containing a permission that is not the module's
  own or not declared, bound to a scope type a contained permission does not accept, or containing a
  protected permission;
- a display entrypoint gated by a protected permission, because a display may never hold one;
- an account event type or version the contract does not define, one declared twice, or account
  events without `database: { abi: 1 }`;
- a post-registration step or audit action outside the module's namespace, or declared twice;
- audit metadata with more than 16 keys, an `enum` without values or with a repeated value, or
  `values` on a field that is not an `enum`.

**Account events are delivered** from the first Core release with Stage 2 task 11
([event-delivery.md](../development/event-delivery.md)). A module that declares `account.events`
receives `context.accounts` during `register` (bind a handler for every declared type, and exactly
one reconciler, or registration fails) and the status lookup on its runtime contexts. On an earlier
0.2.x Core the declaration is inert and `context.accounts` is absent, so write
`accounts?.handle(…)` while your range admits such a Core, and raise `compatibility.platform` to the
first release that delivers events once it is published. Display names arrive with task 15
(below); post-registration steps are defined, but no Core provides them yet (task 35). The audit
recording API arrives with task 46.

#### Account identifiers are exact

An Account identifier names exactly one Account and is never transformed: validate it with
`isEkklesiaUserId` (from `@ekklesia/module-sdk`), compare it with `===`, store it in a `text` column
exactly as given, and never trim, case-fold, or normalize it. `a` and U+00A0 followed by `a` are
different Accounts. [Account identifiers in a module](account-identifiers.md) has the rules, the
compatibility notes for the package train with #273 step 273b, the upgrade procedure for an
installation that holds identifiers older module builds mishandle, and the identifiers to verify
with.

#### Showing someone's name

A module that declares `account.displayNames` receives `context.accounts` on its **route** handler
contexts: `displayNames(accountIds)`, for at most 100 identifiers per call (ADR 0075 §2, ADR 0088 §8).

- **It is the viewer's, not the module's.** It is built for each request and bound to that request's
  principal. It takes identifiers only, so a module can never resolve names on anyone else's behalf.
- **Core decides, on every call.** It refuses an anonymous or device principal, then evaluates
  `core.accounts.display-names.read` for the viewer. A refusal throws `AccountLookupError`
  (`ACCOUNT_DISPLAY_NAMES_DENIED`) with no partial result, so show identifiers, or nothing, instead.
- **It returns only names.** An unknown identifier gets `null`, without saying whether it ever existed.
  A deactivated Account keeps its name. There is never an email, a verification state, or a Person.
- **Never store a name.** Ask when you render, for the person looking. Event handlers, reconcilers, and
  lifecycle hooks have no principal, and so no resolver.

`templates/module`'s `GET /account-links` is the worked example.

#### Handling account events

```ts
register({ accounts }) {
  accounts?.handle("core.account.deleted", async (event, transaction, context) => {
    // 1. Already handled? Delivery is at least once.
    const recorded = await transaction.query({
      text: "INSERT INTO example_handled_account_events (event_id) VALUES ($1) ON CONFLICT DO NOTHING",
      values: [event.id],
    });
    if (recorded.rowCount === 0) return;
    // 2–3. Act on the Account's current status, never on the event alone.
    const [status] = await context.accounts.status([event.payload.accountId]);
    if (status?.status === "absent") {
      await transaction.query({
        text: "DELETE FROM example_account_links WHERE account_id = $1",
        values: [event.payload.accountId],
      });
    }
    // 4. The recorded id and the delete commit with the delivery's acknowledgement.
  });
  accounts?.reconcile(async (scope, { accounts, database }) => {
    // Walk only the references you already hold, at most 100 per status call.
  });
}
```

- **`event.payload.accountId` is exactly the stored identifier.** Use it as delivered, key your data
  by it, and never re-parse it with a schema that could change it
  ([Account identifiers in a module](account-identifiers.md)).
- **At least once, in order within each Account's stream**, and nothing across Accounts. The
  handler's writes through `transaction` commit exactly once, with the acknowledgement. Anything else
  it does (mail, an external call) may repeat: make it idempotent by `event.id`.
- **Act on status, not on the event** (ADR 0085 §6): `absent` is final (identifiers are never
  reused), so remove or unlink only then; `deactivated` allows only reversible actions; on `active`
  do nothing destructive, whatever the event says. A stale event never authorizes an irreversible
  action.
- **A new consumer never receives `created` for Accounts that already existed.** Your reconciler
  checks the references you already hold; there is no listing of every Account (ADR 0085 §6.6).
- **A reconciler writes only through the `database` it is given.** That executor belongs to one
  attempt and is fenced. Once the attempt ends (it resolves, fails, passes its deadline, or delivery
  stops), nothing written through it commits. A write made through any other executor is not fenced,
  and could land after newer events. Keep reconcilers idempotent: an attempt may be cut short and
  retried.
- **An event proves a change committed, not that it was authorized** (ADR 0085 §2.7).
- A handler has ADR 0020's 10-second deadline. A failing handler defers only that Account's stream;
  five consecutive failures pause your module's delivery; neither ever affects another module or
  slows an Account change.

`templates/module` is the worked example.

**Route scopes** (ADR 0076 §7, ADR 0094) are accepted by `http.route`: see
[Scoped routes](#scoped-routes-and-checking-access-in-your-handler).

### Compatibility ranges

`compatibility.platform` and `compatibility.moduleSdk` are checked against the running platform for
**every installed module, enabled or not, before anything else happens to it**. A module that does
not support the running platform is never loaded, registered, or given a permission, and the
platform refuses to start (ADR 0028). Disabling it does not help, because compatibility is checked
before enablement. The refusal names the module, its version and manifest version, what it
requires, what is running, and the recovery: install a release that supports the platform, or remove
the module from module storage (its data is kept, and it comes back with the module).

So the range is a promise to every installation:

- **Start it at the first platform that provides everything you use,** and never before the first one
  that reads your manifest version. A platform older than that refuses the manifest outright.

  | Manifest version | First platform that reads it |
  | --- | --- |
  | 8 | 0.2.0 |
  | 9 | 0.2.6 |
  | 10 | 0.2.10 |
  | 11 | 0.2.15 |
  | 12 | 0.2.17 |

  A manifest of version 10 or later that admits anything older is refused. Versions 8 and 9 are not refused for
  this, because modules made from earlier templates declared `^0.2.0`, but `pnpm doctor` names them.
- **Your released version keeps working until 0.3.0**
  ([ADR 0175](../architecture/decisions/0175-released-modules-keep-working-until-0-3-0.md)). What runs on one 0.2 release
  runs on every later one, so you need no new version because Ekklesia got one, and `<0.3.0` is a safe end. It
  covers what this guide describes. Ekklesia checks it on every change by running the published first-party modules.
- **End it before the next minor release, until you have tested on it.** Before 1.0 a minor release
  may break modules, so write `>=0.2.17 <0.3.0` and widen it in a release you have tested on the next
  minor line. `pnpm doctor` names each installed module whose range excludes the next minor
  (`modules.compatibility`), and Ekklesia's release workflow refuses to release a version that a
  first-party module's latest release excludes (#153).

### Icons in your module's UI

Lucide is Ekklesia's icon vocabulary
([ADR 0058](../architecture/decisions/0058-dashboard-shell-navigation-and-lucide-icons.md)). If your
UI needs icons, depend on `lucide-react` and import each icon by name, rather than drawing your own
SVGs (module `.svg` presentation assets are rejected by `pnpm boundaries` anyway). Treat icons as
decorative: give every control a text name, visible or visually hidden, and keep the icon
`aria-hidden`. The icon the **Dashboard's sidebar** draws for your module is different: you name it
in your manifest (`navigation.icon`), and the Dashboard draws it — see
[Module navigation](#module-navigation).

### Your module's display name

`name` — required by the manifest since version 1, trimmed, 1–120 characters — is what a person sees
in Ekklesia's Dashboard navigation. It is your module's **product identity**: what the product is
called, which you own. Set it to something a church staff member would recognize ("Livestream"), not
your package name or module id.

**You do not declare where your module appears.** Dashboard groups — "Media", "Planning", "Sunday
Production" — are presentation configuration an administrator owns, stored by the platform and
changed at any time without touching your module
([ADR 0027](../architecture/decisions/0027-dashboard-navigation-and-flat-modules.md)). There is no
manifest field for a folder, a group, an order, or a category, and adding one would make a rendering
preference into module structure. What you *do* declare is what your module is: its icon and its
primary pages ([Module navigation](#module-navigation)).

That separation also means grouping never affects you. Two modules sharing a folder have no
relationship: no dependency, no ordering, no shared anything. If your module genuinely needs another
module's functionality, declare it in `dependencies.modules` — that is the only kind of module
relationship the platform has, and it is what orders discovery and startup. An administrator moving
your module into a different folder changes nothing about your artifact, your API root, your
permissions, your dependencies, or when you start.

Every artifact entrypoint must be a compiled ESM `.js` or `.mjs` file — `server`, `schema`, `jobs`,
`ui`, and `display.artifact` alike. `migrations` is the one directory entrypoint. All paths begin
with `./`, remain inside the package, and exist. Production never imports source TypeScript directly.
A display artifact must remain distinct from every other configured entrypoint before and after
symlink resolution. Modules with no tables omit `entrypoints.schema`; modules with no migration
history omit `entrypoints.migrations`; modules may omit `ui`, `display`, or both.

Unknown manifest properties are still rejected. A `dashboard`, `surface`, `client`, `web`, or
`renderers` key fails validation — and the manifest deliberately has no group, folder, parent,
menu, or ordering field. Dashboard organization is presentation configuration owned by the
Dashboard, never module architecture. `navigation` declares only your module's own icon and pages.

Storage bucket IDs are logical names scoped to the module. Modules may request multiple buckets.
Core will later map them to deployment-specific physical S3 buckets and provide scoped access;
module code must not configure SeaweedFS or another S3 client directly.

## Declaring UI entrypoints

A module may declare a primary/management UI, a dedicated display UI, both, or neither. The roles
are separate artifacts because a full-viewport display is not a Dashboard screen with hidden chrome:

```json
{
  "contributions": [
    {
      "id": "calendar.signage-slide",
      "version": "1.0.0",
      "capability": "signage.slide-renderer",
      "capabilityRange": "^1.0.0",
      "artifact": "./dist/contributions/signage-slide/index.js",
      "description": "Renders an upcoming-events slide for a signage timeline."
    }
  ],
  "entrypoints": {
    "server": "./dist/server/index.js",
    "schema": "./dist/schema/index.js",
    "migrations": "./drizzle",
    "ui": "./dist/ui/index.js",
    "display": {
      "artifact": "./dist/display/index.js",
      "permission": "calendar.display.view"
    }
  }
}
```

Both artifacts obey the same compiled-entrypoint rules as `server` and `schema`: package-relative,
inside the module before *and* after symlink resolution, a real `.js`/`.mjs` file, and never source
TypeScript. The display path must not collide with any other entrypoint. Its permission must be one
of this module's own declarations and must use `authenticated` or `restricted`, never `public`;
anonymous/device display identity is deferred. There is one display role per module for now. Named
variants and targeting are later contracts, not ad hoc manifest keys.

### What the artifact must export

Each artifact default-exports one definition, built with `defineModuleUi` from
`@ekklesia/module-ui-sdk` (ADR 0022):

```tsx
import { defineModuleUi } from "@ekklesia/module-ui-sdk";
import { createRoot } from "react-dom/client";
import { Editor } from "./editor.js";

export default defineModuleUi({
  id: "announcements",
  version: "0.1.0",
  mount(container, context) {
    const root = createRoot(container);
    root.render(<Editor context={context} />);
    return () => root.unmount();
  },
});
```

`id` and `version` are build-artifact identity markers and must match your manifest, exactly like the
ones in `defineModuleRuntime`. A host verifies both against the manifest it already validated, so a
stale UI bundle is caught rather than mounted.

`mount` receives a container element and the host context, and returns an unmount function or
nothing. If your mount acquires anything — a React root, a subscription, a timer, an event listener —
return an unmount and release it there, the same discipline your `stop` hook follows.

React is the supported way to write module UI. It is deliberately **not** part of the contract: the
platform hands you an element and a context, so your framework choice and the host's stay
independent. Primary and display artifacts use this exact same ABI and context. There is no mode
flag, `presentation.kind`, Dashboard boolean, or host identity to branch on; the separately declared
artifact is the role selection.

### What the host gives you

`mount` receives these members, and nothing else is available. `navigation` and `installation` are
optional, so feature-detect them: a host that has no addressable pages leaves out the first, and an
earlier host the second.

| Member | What it is |
| --- | --- |
| `moduleId` | Your module's id, so you never re-derive it from a URL |
| `api` | `request(path, init)` against **your own** module API — see below |
| `principal` | Who is viewing: `ModuleUiPrincipal`, either `{ kind: "anonymous" }` or `{ kind: "authenticated", userId }` |
| `permissions` | `has(permissionId)` — a presentation hint, never a security check |
| `realtime` | `subscribe(channel, handlers)` against **your own** module's live state — see [Realtime state](#realtime-state) |
| `contributions` | Renderers other modules contributed to capabilities **you** provide — see [Browser contributions](#browser-contributions) |
| `display` | Your display page's URL, or `undefined` when you publish none |
| `navigation` | Where your module is, and how it moves between its own pages and to its Settings page — see [Module navigation](#module-navigation). Optional: absent on the display host |
| `installation` | The church's time zone — see [The church's time zone](#the-churchs-time-zone). Optional: absent when the host doesn't say |

Module configuration and diagnostics reporting are **not** in the contract.
They need designs that do not exist, and a speculative field frozen into a public contract is harder
to remove than to add.

The host **theme** is deliberately not a context member either, and that is not a gap: design tokens
reach your artifact as inherited CSS custom properties rather than as data (ADR 0039). You import
`@ekklesia/design-tokens` and write `var(--ekklesia-…)`; the host installs the values at its own
root. Nothing is negotiated at run time, so there is no token map to keep in sync and no host that
can forget to pass one.

### Module navigation

Your module is a first-class part of the Dashboard
([ADR 0063](../architecture/decisions/0063-module-navigation-contract-manifest-v9.md)). Declare its
icon and primary pages in the manifest (version 9):

```json
"navigation": {
  "icon": "monitor-play",
  "landingLabel": "Playback",
  "landingIcon": "play",
  "pages": [
    { "id": "timelines", "label": "Timelines", "icon": "calendar", "path": "timelines" },
    { "id": "images", "label": "Images", "icon": "image", "path": "images" },
    { "id": "displays", "label": "Displays", "icon": "monitor", "path": "displays" }
  ]
}
```

Opening a module that declares one or more pages switches the sidebar (and the collapsed rail and the
phone drawer) to your module's own navigation
([ADR 0068](../architecture/decisions/0068-module-focused-dashboard-navigation.md),
[ADR 0069](../architecture/decisions/0069-module-landing-entry-and-single-page-modules.md)):

```text
← Signage            your name, as plain text: identification, not a link

▷ Playback           your landing view, /signage — always first
▦ Timelines          your declared pages, in manifest order
▨ Images             (each with the icon you declared, if any)
▭ Displays
─────────
⚙ Settings           your Settings page, when you declare configuration
```

A module that declares **no** pages — every version 8 module, and a version 9 module that omits `pages`
or leaves it empty — has no module navigation at all: its link in the global sidebar opens it
directly and the global sidebar stays. Declaring Settings does not change that.

**The icon.**

- `icon` is a Lucide name from `MODULE_NAVIGATION_ICONS` (`@ekklesia/contracts`, re-exported by
  `@ekklesia/module-sdk`), a curated set of generic subjects. A name outside it fails validation, so
  you'll know at packaging time.
- Omit it and the Dashboard draws its generic module icon.
- Never ship an SVG or a URL for it.

**The landing view's label.**

- **Declare it if your module has pages.** `landingLabel` says what your landing view (`/<module-id>`)
  is called in your module's navigation. Name what a person does or sees there — "Playback",
  "Directory", "Calendar" — as a short noun, like your page labels. Not your module's name (the
  header already says it) and not a generic word like "Home" or "Overview". The same rules as a
  page `label`: 1–60 characters, plain text, no control characters.
- It is optional so that older manifests stay valid. Omit it and the Dashboard calls the entry by your
  module's own name (`name` in the manifest). The Dashboard never substitutes "Home".
- It only names your existing root. It is not a page: it has no `path` or `id`, adds no route, and
  `/<module-id>/playback` is still *Page not found* unless you declare it. It is shown only when you
  declare pages.
- It needs a platform and SDK that know the field (the Core release that shipped ADR 0069); set
  `compatibility.platform` and `compatibility.moduleSdk` accordingly when you adopt it. Older
  platforms refuse an unknown `navigation` key. A manifest that omits it works everywhere version 9
  is supported.

**Icons on your landing entry and pages.**

- `landingIcon` (beside the landing entry) and `icon` on any page are optional Lucide names from the
  same `MODULE_NAVIGATION_ICONS` registry as `navigation.icon`. A name outside it fails validation at
  packaging time; never ship an SVG, markup, or a URL.
- Omit one and that entry is text only. The Dashboard draws no placeholder, so you may icon some
  entries and not others — but a list reads best when every entry has an icon, or none does.
- Choose an icon for the subject of the entry (a calendar for Timelines, a plug for Providers), not for
  decoration. Icons are decorative to assistive technology: the label is what is announced.
- Like `landingLabel`, they need the Core and SDK release that shipped ADR 0069; older platforms refuse
  them.

**The pages.**

- `pages` are your primary pages, at most 12, in the order the sidebar shows them after your landing
  view, while your module is open.
- `id` is stable and never shown.
- `label` is what a person reads (1–60 characters).
- `path` is relative to your module's root: one to four lowercase kebab-case segments, such as
  `timelines` or `media/library`.
- Paths must be unique, and one page may not sit beneath another's path.
- Don't add a tab bar of your own for these. The sidebar is your primary navigation (DESIGN.md
  §4.4). Tabs inside one resource are still fine.

**Your routes.**

| Address | What it is |
| --- | --- |
| `/<module-id>` | Your landing view, the first entry of your navigation. Never a declared page, so no page has two addresses. To open on, say, Playback, render it at your root, don't declare it, and set `landingLabel` to "Playback". |
| `/<module-id>/<page-path>` | A declared page. |
| `/<module-id>/<page-path>/…` | Anything beneath a declared page: your detail views (`media/sermons/123`), with no manifest entry. |
| anything else under your id | The Dashboard's *Page not found*. Your UI isn't mounted for it. |

A refresh, a bookmark, and Back and Forward all land on the same route.

**Moving around: `context.navigation`.** Never touch `window.location` or `window.history`, and
never build a Dashboard URL yourself:

```tsx
const { navigation } = context;            // optional: absent on the display host
navigation?.location();                    // { path: "media/sermons/123", page: "media" }
navigation?.subscribe(() => rerender());   // every move: yours, the sidebar's, Back and Forward
navigation?.navigate("timelines");         // or { replace: true } to respell the current entry
const link = navigation?.link("media/sermons/123");
<a href={link.href} onClick={link.onClick}>Sermon</a>   // a real link; new tabs still work
```

- **Paths are relative to your root**, and a leading `/` means the same thing.
- **Refused paths throw.** A path that names anything outside your root, or a page you don't
  declare, throws `ModuleUiNavigationError` (`MODULE_NAVIGATION_PATH_INVALID` or
  `MODULE_NAVIGATION_PATH_UNKNOWN`). There is no way to navigate into another module.
- **You stay mounted.** Your UI is not remounted as it moves between its own pages. Subscribe and
  re-render from `location()`, which returns the same object until something moves.
- **A move takes the focus; a replace doesn't interrupt typing.** Opening another page moves the
  focus to the page and scrolls to its top. With `{ replace: true }`, both stay as they are while the
  focus is inside your module, so a record saved while someone types can get its own address.

**Your Settings page.** If your module declares `configuration`, its settings live at
`/settings/<module-id>` (ADR 0061). `navigation.settings` opens that page, or `undefined` means this
viewer can't:

```tsx
navigation?.settings?.open();   // or navigation.settings.link() for a real <a>
```

The host carries where your module is as the place to come back to
(`/settings/<module-id>?return=%2F<module-id>%2Ftimelines`). Settings' Back then returns to exactly
that page, after refresh too. You never build or validate the return address: the host does,
accepting only real pages of running modules on this Dashboard.

**Version 8 modules.** A module still on version 8 keeps working unchanged: the generic icon, its root
as its only page, and settings detected from `configuration` as before. Rebuilt against the new SDK,
it also receives `navigation`, with only its root, and can link to its Settings page.

### Never build your own API URL

Ask the host for a path relative to your own module's API root:

```ts
const response = await context.api.request("posts");
```

Do **not** write `/api/v1/modules/announcements/posts`. That prefix is Ekklesia's private deployment
detail. A standalone host serving only your module may expose the same routes at `/api`, at a
different origin, or behind a proxy — and a module that builds the URL itself silently stops being
hostable anywhere but Ekklesia. The host resolves the path and owns credentials, base URL, and
platform headers; your UI never sees a session token.

`request` returns a `Response`, the same Fetch vocabulary your backend routes already speak.

### Client-side permission checks are UX, not security

`context.permissions.has("announcements.posts.publish")` tells you what the host believes, so you can
hide an action or disable a control. `has` means held unscoped (everywhere). For a scoped permission,
`context.permissions.scopes?.(id)` answers `"all"`, the viewer's own scopes (at most 100), or an empty
list (ADR 0094 §6). It is optional, so feature-detect it. **It is not a security boundary.** Server-side authorization is
the only authority: your routes are enforced by Core's `requirePermission` middleware regardless of
what any browser decided. Checking `has()` and then calling your API is still fully authorized
server-side; skipping the check is still denied. The point is that a user does not see a button that
would fail.

### Your UI is trusted code in the host's page

Module UI runs in the same browser JavaScript realm as the host shell. There is no iframe, no
sandbox, and no capability confinement — your UI can reach the host page and any global the browser
exposes. This matches the backend model: installing a module already means running its code in the
API process. Write module UI as trusted first-party code, because that is what it is. See
[Security model and deployment trust boundaries](../development/security.md).

### Building your UI

Put each declared role at its fixed source path and build once:

```text
src/ui/index.tsx          → entrypoints.ui
src/display/index.tsx     → entrypoints.display.artifact
             pnpm build
```

You write no bundler configuration. `@ekklesia/module-ui-build` owns all of it
([ADR 0023](../architecture/decisions/0023-module-ui-build-pipeline.md)), and your package's build
script runs both halves of the module:

```json
{
  "scripts": {
    "build": "tsc --project tsconfig.build.json && ekklesia-build-module-ui"
  },
  "dependencies": {
    "@ekklesia/module-ui-sdk": "workspace:*",
    "react": "19.2.8",
    "react-dom": "19.2.8"
  },
  "devDependencies": {
    "@ekklesia/module-ui-build": "workspace:*",
    "@types/react": "19.2.18",
    "@types/react-dom": "19.2.4"
  }
}
```

Output paths are **read from your manifest**, not inferred, so declarations and produced artifacts
cannot drift. Source paths are the exact conventions above; module authors do not configure them.
The builder resolves and preflights all roles in deterministic `ui`, then `display` order, compiles
both in memory, and writes only after every declared bundle succeeds. A missing or broken display
source therefore cannot leave a newly written primary artifact (or vice versa).

```json
{
  "entrypoints": {
    "ui": "./dist/ui/index.js",
    "display": {
      "artifact": "./dist/display/index.js",
      "permission": "calendar.display.view"
    }
  }
}
```

A module may declare either role alone. Declaring neither is not an error — the build reports that
there is nothing to build and exits successfully, so the same script works for a backend-only module.

The build fails, loudly and with esbuild's own file-and-line diagnostics, when your TSX does not
compile, an import cannot be resolved, the declared path is unsafe or is not a `.js`/`.mjs` artifact,
or a declared role's fixed source is missing. It also refuses any display output that could
overwrite `server`, `schema`, `migrations`, `jobs`, or primary UI before invoking esbuild.

#### TypeScript projects

Keep UI and backend TypeScript separate. Your Node project already includes `src/**/*.ts`, which does
not match `.tsx`, and a UI project covers the browser half:

```json
{
  "extends": "@ekklesia/typescript-config/browser-react.json",
  "compilerOptions": { "noEmit": true, "types": [] },
  "include": [
    "src/ui/**/*.tsx",
    "src/ui/**/*.ts",
    "src/display/**/*.tsx",
    "src/display/**/*.ts"
  ]
}
```

`"types": []` is deliberate, and as of
[ADR 0024](../architecture/decisions/0024-browser-safe-ui-sdk-and-host-loader.md) it actually holds:
`process.env` in a UI file fails to compile even though the file imports `@ekklesia/module-ui-sdk`.
It did not hold previously — the SDK imported `@ekklesia/contracts`, whose barrel pulled Drizzle's
types and with them Node's globals into every module UI program. The SDK now has **no dependencies at
all**, so importing it cannot drag a backend type graph into your browser code, and a compile test in
that package proves both directions.

`noEmit` is also deliberate — TypeScript only checks types here; esbuild produces the artifact.

#### What is in your artifact

**React is bundled into it.** Your artifact is self-contained: it resolves nothing at run time and
needs no React from its host, which is what lets the same file run under Ekklesia and under a future
standalone host that may not use React at all. The cost is that a page hosting several module UIs
loads several React copies, and artifacts are large (the template's is roughly 570 KB, unminified so
an operator can review it). That is accepted for now and can be optimized later **without changing
the contract**, because the contract is a mount function rather than a component.

### Design tokens and shared elements

Your UI may import two shared design packages, and only those two
([ADR 0039](../architecture/decisions/0039-shared-design-tokens-and-elements.md)):

| Package | What it is |
| --- | --- |
| `@ekklesia/design-tokens` | The platform's global semantic theme — a validated, enumerable registry of named values and the `var(--ekklesia-…)` references for them |
| `@ekklesia/ui` | The foundational Ekklesia elements, every one of them built from those tokens |

```tsx
import { designToken } from "@ekklesia/design-tokens";
import { Badge, Button, EkklesiaUiStyles, Panel } from "@ekklesia/ui";

export function Slides({ context }: { readonly context: ModuleUiHostContext }) {
  return (
    <>
      <EkklesiaUiStyles />
      <Panel actions={<Button variant="primary">Add slide</Button>} title="Slides">
        <p style={{ color: designToken("text.secondary") }}>Nothing scheduled yet.</p>
        <Badge tone="warning">Paused</Badge>
      </Panel>
    </>
  );
}
```

Render `<EkklesiaUiStyles />` once, near the top of your tree. It puts the element stylesheet into
whichever root your artifact is mounted in, so you never have to know whether that is a document or
an isolated root.

**Use semantic names, not colours.** `designToken("text.danger")` says what the text *means*;
`#9f1239` says what it looks like today. An installation that changes its theme changes the first
and not the second. `designToken` only accepts registered names, so a typo is a compile error.

**Never define an `--ekklesia-*` custom property.** Those are the platform's global theme variables,
and inventing one would create a global a future theme editor could not enumerate and another module
could unknowingly depend on. You may derive as many *private* aliases as you like inside your own
artifact, under your own prefix:

```tsx
<div style={{ "--calendar-row-gap": designToken("spacing.sm") } as CSSProperties}>
```

The host installs the default token values at its own root, and CSS custom properties inherit
through an isolated artifact's boundary — so the tokens are simply there, with nothing to import at
run time and nothing for the host to hand you.

**Light, Dark, and System come with the tokens**
([ADR 0060](../architecture/decisions/0060-light-dark-system-theme-and-motion.md)). The host decides
the appearance, and the token values change under you — live when the person's system switches —
inside your isolated root too. Your UI is themed for free as long as every colour it uses is a token:
never assume a white background, black text, or one brand colour, and never set the appearance
yourself. `color-scheme` follows as well, so native inputs and scrollbars match. Colours that
represent *content* rather than interface — a preview of what a physical screen shows, an uploaded
image — are yours to keep literal.

**Layer overlays with a layer token, not a guessed `z-index`**
([ADR 0072](../architecture/decisions/0072-layer-tokens-and-the-stacking-order.md)). Your page is in
the content layer, below the Dashboard's navigation, and needs no `z-index` of its own. Something you
draw over the page uses the layer it is — `layer.popover` for a menu, `layer.modal` for a modal
dialog and its backdrop, `layer.notification` for a notification — so it is ordered against the
navigation and the shared elements. A `z-index` at or above `layer.navigation` on ordinary content
paints it over the sidebar's flyouts.

```css
.calendar-menu { position: fixed; z-index: var(--ekklesia-layer-popover); }
```

**Build forms from the shared controls.** Put each one in a `Field`, which ties its label, hint, and
error to it: `TextInput` for one line, `TextArea` for a message or a description, `Select` or
`SelectMenu` for a choice, and `Checkbox`. For a date or a time, use `TextInput` with `type="date"` or
`type="time"`: the browser's own picker, in the shared look.

```tsx
<Field hint="Shown on the church's displays." label="Message">
  {(control) => <TextArea {...control} name="message" rows={6} />}
</Field>
```

**Animate for a motion token, not a literal duration.** `motion.duration-short` (transitions) and
`motion.duration-ambient` (a gentle, continuous indication) are zero when motion is reduced — by the
system or by the person's preference — so an animation that uses them needs no
`prefers-reduced-motion` rule of its own, and honours an explicit "allow motion" that such a rule
would ignore:

```css
.calendar-panel { transition: opacity var(--ekklesia-motion-duration-short) ease; }
```

**Round corners with `radius.sm`, `radius.md`, or `radius.lg`.** They scale together from one
`radius.scale` value, so a church's chosen roundness reaches your UI without you changing anything.

Every other shared package stays rejected inside a module: `@ekklesia/api-client`,
`@ekklesia/auth-client`, `@ekklesia/surface-sdk`, and `@ekklesia/module-ui-host` are not yours to
import, and `pnpm boundaries` says so.

### Confirmations, toasts, errors, loading, and Back

`@ekklesia/ui` also carries the interactions DESIGN.md fixes for every screen
([ADR 0059](../architecture/decisions/0059-shared-interaction-primitives.md)); use these rather than
building your own:

- **`ConfirmationDialog`** for any action worth confirming. You choose the severity: `tone` stays
  `default` for a simple confirmation, becomes `"destructive"` for an action that matters, and adds
  `requiredPhrase` (`"DELETE"`, or the item's own name) only for the most serious ones. Name the
  action for what it does (`confirmLabel="Delete display"`), name the resource and the consequence in
  `description`, and set `busy` while the action runs.
- **`ToastProvider`** once near the top of your tree, and `useToasts().show({ tone, title })` where
  something worth confirming happened. Errors stay until dismissed; everything else times out once it
  has been read.
- **`ErrorState`** with a plain `title` and `description`, recovery `actions`, and — collapsed —
  `details` and a `reference`. Pass a sanitized code or message as `details`, never a caught exception.
- **`SkeletonGroup`** labelled with what is loading, containing `Skeleton`s in the shape of the content.
- **`CopyField`** for a value someone copies exactly, such as an identifier: it shows the value as
  text and copies it only when its button is pressed, through the button's own window, so it works in
  your UI's isolated root. Where the browser has no clipboard (a page not served over HTTPS), it says
  so and the value stays selectable.
- **`PageHeader`** with `back` on a nested page. Your module decides where its own Back goes; a link
  into the Dashboard's Settings will carry a validated return target once the module navigation
  contract exists.

Never call `window.alert`, `window.confirm`, or `window.prompt`. Ekklesia's own lint refuses them;
enable the same rule in your module's `biome.json`:

```json
{ "linter": { "rules": { "suspicious": { "noAlert": "error" } } } }
```

### Styling: a stylesheet compiled into your artifact

Author plain `.css` beside your UI source, import it, and declare it
([ADR 0040](../architecture/decisions/0040-module-stylesheets-and-artifact-isolation.md)):

```text
src/ui/index.tsx
src/ui/styles.css
```

```tsx
import { defineModuleUi } from "@ekklesia/module-ui-sdk";
import { EKKLESIA_UI_STYLESHEET } from "@ekklesia/ui";
import styles from "./styles.css";

export default defineModuleUi({
  id: "announcements",
  version: "0.1.0",
  styles: `${EKKLESIA_UI_STYLESHEET}\n${styles}`,
  mount(container, context) { /* … */ },
});
```

TypeScript needs to know what a `.css` import is. Copy the template's `src/module-styles.d.ts` into
your module and include it in your UI TypeScript project:

```ts
declare module "*.css" {
  const stylesheet: string;
  export default stylesheet;
}
```

**There is no sidecar file.** `@ekklesia/module-ui-build` compiles each stylesheet — resolving local
`@import`s — into your declared JavaScript artifact as text. One declared file still contains
everything, so there is nothing extra to publish, nothing for a host to fetch, and no way for your
CSS to become an asset nobody serves. That was the exact hazard that kept stylesheets out until now.

Two rules are enforced by the build, each with its own error:

- **Reference Ekklesia's global theme variables; never declare one.** `--ekklesia-*` belongs to the
  registry a future theme editor enumerates (ADR 0039). Derive private aliases under your own prefix
  freely: `--announcements-slide-gap: var(--ekklesia-spacing-sm)`.
- **Every `@import` must resolve to a local file.** A remote import would make your artifact fetch a
  stylesheet at run time, and a declared artifact has to be self-contained.

Plain `.css` only. `.scss`, `.less`, and other dialects stay rejected — adding a preprocessor is a
toolchain decision that needs its own ADR. A CSS `url()` pointing at a local image or font also fails
the build: no asset loader is configured. Use a data URL, or serve real media from your module's
object storage.

**Fit the page's width.** The Dashboard page scrolls up and down as a whole and never sideways:
whatever is wider than it is cut off. Let long words and addresses wrap
(`overflow-wrap: anywhere`, `min-width: 0` on grid and flex children), and give something that has to
be wide, such as a table, its own `overflow-x: auto`. `position: sticky` works: a bar with the main
action can stay at the bottom of a phone's screen (pad it with `env(safe-area-inset-bottom)`).

`pnpm boundaries` allows `.css` inside `src/ui/` and `src/display/` only. A stylesheet anywhere else
in your module is a file no build reads and no host loads.

### Your artifact renders in its own isolated root

Every browser artifact — primary UI, display UI, and any renderer you contribute — is mounted inside
a Shadow DOM root the host creates, with your stylesheet installed in it:

```text
host container
└─ <div data-ekklesia-module-ui>
     #shadow-root (open)
       ├─ <style>  host base rules, then your declared CSS
       └─ <div>    ← the container your mount() receives
```

What that buys you, and what it costs:

- **Your selectors cannot leak out**, and the Dashboard's cannot leak in. Write `.slide` without a
  prefix and without worrying about another module's `.slide`.
- **Design tokens still reach you.** CSS custom properties inherit through the boundary, so
  `var(--ekklesia-…)` resolves from the values the host installed at its root. Nothing to import at
  run time, nothing for the host to pass.
- **Two artifacts of your own module are isolated from each other too.** Your management UI and your
  display share styles only if they share a source file.
- **Your DOM is not in the host document's tree.** `document.querySelector` from outside will not
  find your elements — including in your own tests, which should mount the artifact and query inside
  the root the loader hands `mount`.
- **You get no box by default.** The host's two wrapper elements are `display: contents`, so you lay
  out exactly where the host put you. A full-viewport display that needs a real box overrides it:
  `:host { display: block }`, which works because the host installs its base rules *before* yours.
- **Mount and unmount are deterministic.** The host installs your stylesheet once per mount and
  removes the whole root on unmount, so repeated mounts never accumulate styles and a cleanup that
  throws still cannot leave your CSS behind. You never install or remove your own `<style>`.

**This is not a sandbox.** Your artifact is trusted first-party code in the host's own JavaScript
realm and can reach `document` if it wants to; the root is `open` for exactly that reason. It is a
correctness boundary for styles, and nothing more. See
[Security model and deployment trust boundaries](../development/security.md).

### The mount ABI is versioned

`defineModuleUi` stamps the browser mount ABI version onto your artifact — you never write it. A host
verifies it before mounting, and an artifact built against an older SDK fails with
`MODULE_UI_ABI_UNSUPPORTED` rather than being mounted under guessed semantics.

Migrating from ABI 1 is one `pnpm build`. If you declare no stylesheet, no source change is needed at
all; if your own tests assert on module DOM, they need to look inside the isolated root.

### What you may and may not use today

`pnpm boundaries` enforces `modules-do-not-own-ui`, narrowed precisely (ADR 0022) and **unchanged by
the build pipeline** — adding the pipeline required no boundary relaxation at all:

| Allowed in a module | Still rejected |
| --- | --- |
| `.tsx` source, and plain `.css` inside `src/ui/` or `src/display/` | `.jsx` (strict TypeScript only), `.css` outside a browser source root, `.scss`/`.less`/`.styl`, `.vue`, `.svelte`, `.astro`, `.mdx`, `.svg`, `.html` |
| `react`, `react-dom` | Every other framework, plus `react-router-dom` (routing is the host's), `react-native`, `@vitejs/plugin-react` |
| `@ekklesia/module-ui-sdk`, `@ekklesia/module-ui-build`, `@ekklesia/design-tokens`, `@ekklesia/ui` | Every other shared role: `api-client`, `auth-client`, `surface-sdk`, `module-ui-host` |

You do not need a bundler plugin — `@vitejs/plugin-react` and friends stay rejected because
`@ekklesia/module-ui-build` owns the bundler entirely.

Layer rules are unchanged: module UI source may not import Core, an app, a surface, a builder, or
another module. An unsupported framework aliased behind an allowed name — `"react": "npm:vue@3"` —
is resolved and rejected by its real target.

> **Your artifacts are served, and Ekklesia's surfaces mount them.** The platform publishes primary
> UI at `GET /api/v1/module-ui/<module-id>/<version>` and display UI at the sibling `/display`
> artifact URL
> ([ADR 0025](../architecture/decisions/0025-trusted-module-ui-asset-publication.md)) and its browser
> surfaces discover and mount them
> ([ADR 0026](../architecture/decisions/0026-minimal-ekklesia-module-ui-host.md)). That shell is a
> module list and a mount target, not a Dashboard. See
> [How a host loads your UI](#how-a-host-loads-your-ui) and
> [What actually mounts your UI](#what-actually-mounts-your-ui).

### What this does and does not do today

Discovery parses the manifest as inert JSON, resolves each declared browser path, validates it, and
records it on the discovered module. That is all. **Nothing in Core imports, evaluates, mounts, or
renders either UI entrypoint** — an artifact that throws on evaluation still discovers successfully,
because it is never evaluated. Hosts perform their own dynamic import and then validate the result with
`parseModuleUiExport`; Core never loads browser code.

Core also never *builds* anything. Building is an authoring and packaging step you run; Core
discovers the compiled artifact you shipped and validates it. Installing a module does not trigger a
build, and neither does starting the API.

### How a host loads your UI

You do not write this — a host does — but knowing the shape explains what your artifact must satisfy.
`@ekklesia/module-ui-host` is the generic loader both Ekklesia and a future standalone host use
([ADR 0024](../architecture/decisions/0024-browser-safe-ui-sdk-and-host-loader.md)):

```text
compiled primary or display artifact
        ↓  asset publication — host-specific; Ekklesia serves it at
        ↓  one exact server-produced artifact URL
browser-loadable module URL
        ↓  loadModuleUi({ source, container, context })
dynamic import → parseModuleUiExport → identity checked against the manifest
        ↓
mount(container, context)
        ↓
MountedModuleUi.unmount()   // idempotent
```

```ts
const mounted = await loadModuleUi({
  source: { moduleId: "example", version: "0.1.0", url: publishedUrl },
  container,
  context,
});
await mounted.unmount();
```

What that means for you as a module author:

- **Your `id` and `version` must match your manifest.** They are checked *before* `mount` runs, so a
  stale artifact is rejected rather than rendered.
- **Return an unmount function if you acquire anything.** The host calls it once; calling it again is
  a no-op. Returning nothing is fine if you acquired nothing.
- **If your `mount` throws, nothing is registered as mounted** and the host is told the mount failed.
  The loader does not clear your container — the host owns it and decides what a failure looks like.
- **Your UI may be mounted more than once**, into different containers, if your implementation
  supports it. Each mount gets its own cleanup.

### How Ekklesia publishes your artifact

Core resolves each declared browser artifact to a path on the *server's filesystem*, which a browser
cannot import. Ekklesia turns each role into one exact URL
([ADR 0025](../architecture/decisions/0025-trusted-module-ui-asset-publication.md)):

```text
GET /api/v1/module-ui/<module-id>/<version>
GET /api/v1/module-ui/<module-id>/<version>/display
```

Four things about it matter to you as a module author:

- **Only the artifact that role declares is served.** The module id and version in either URL are
  lookup keys, never path components — there is no way to request a second file from your package.
  Your source map, any sibling chunk, and every package-root file stay unreachable. If your UI needs
  an asset, it must be inside the bundle: that is exactly why your stylesheet is compiled into the
  artifact as text rather than published beside it (ADR 0040), and why a bundled image or font is
  still not supported.
- **The version must match exactly.** A request for any other version is refused rather than served
  your installed artifact, so a stale host cannot mount something it did not ask for.
- **Your artifact bytes are public.** These two routes require no authentication — fetching code
  grants no
  authority, and your backend routes remain permission-enforced regardless. Never put a secret, a
  private endpoint, or anything you would not publish in your UI bundle.
- **It is served byte-for-byte, never executed on the server.** No transformation, no re-bundling, no
  evaluation. What `pnpm build` produced is exactly what a browser receives.

The response carries `Content-Type: text/javascript; charset=utf-8`, `X-Content-Type-Options:
nosniff`, `Cache-Control: no-cache`, and a strong `ETag`, so rebuilding your module at the same
version is picked up on the next request rather than being cached indefinitely.

### What actually mounts your UI

Ekklesia's browser shell (`surfaces/shell`) asks the server which module UIs exist, and mounts them
([ADR 0026](../architecture/decisions/0026-minimal-ekklesia-module-ui-host.md)):

```text
GET /api/v1/module-ui   →  { id, version, ui.url, api.baseUrl, permissions }
        ↓
loadModuleUi(ui.url)  →  your default export, identity-checked against your manifest
        ↓
mount(container, context)
```

Three things follow for you:

- **Your module appears automatically once it is installed and discovered.** The shell has no list of
  modules and imports none; yours arrives from the inventory at run time. You register nothing.
- **`context.permissions` reflects a real server decision** about *your* module's declared
  permissions for the current viewer — not a default, and not the viewer's permissions elsewhere. It
  is still only a hint; your backend route is what actually protects anything.
- **`context.api.request(path)` reaches only your own module's API.** The host resolves it onto your
  API root; a path that escapes it (`"../other-module/records"`, an absolute URL) is refused before
  it becomes a request. Keep asking for relative paths and your artifact stays hostable elsewhere.

> **This is not the finished Dashboard.** The shell renders one level of grouping and mounts the
> selected module. Your module appears under whatever group an administrator placed it in — by its
> `name`, never its id — and under "Other" until someone arranges it. There is no navigation editor,
> no nested folders, no icons, no theme, and no Dashboard Home yet.

### How Ekklesia hosts your display

The display is not part of the primary inventory or Dashboard navigation. For a module that is
eligible, running, and declares `entrypoints.display`, Ekklesia registers exactly these routes:

```text
/display/<module-id>                              stable full-viewport page
/api/v1/module-displays/<module-id>               host descriptor
/api/v1/module-ui/<module-id>/<version>/display   compiled artifact bytes
```

The page and descriptor both require the manifest's display permission through the ordinary Core
authorization evaluator and an authenticated cookie session. A `public` display permission is
rejected; there is no anonymous exception or device token. Artifact bytes are
anonymous for the same reason as primary UI bytes: code alone carries no data authority. Unknown,
primary-only, disabled, and dependency-blocked modules have no display routes and return the normal
sanitized `404`. Enabling, disabling, installing, or changing the manifest takes effect on restart,
not through hot loading.

The stable page runs a separate `surfaces/shell` browser application with no Dashboard navigation,
theme chrome, or primary UI fallback. It asks for the protected descriptor, then passes the exact
artifact URL, module API base, realtime base, principal, and permission hints into the generic
loader. The host owns credentials and routes; your display still calls
`context.api.request("relative-path")` and `context.realtime.subscribe(...)`. Signed object-delivery
URLs remain opaque strings in HTTP or realtime state and should be refreshed according to their
expiry exactly as in any primary UI. Nothing in the display ABI identifies Ekklesia, so the same
artifact remains compatible with a future standalone host.

The display host fills the viewport but deliberately does **not** invoke the browser Fullscreen API.
It shows fixed loading/failure states and offers manual retry; your module owns only the rendered
feature experience and cleanup inside its container. There is one display per module. Display
inventory/management, named variants, targeting, public/device identity, a standalone host,
Announcements migration, and Companion integration are deferred.

### Your display survives a network outage — as code, not as content

A display page is controlled by a service worker that caches **the shell and the declared code**: the
page, the host script, your display artifact, and every contributed renderer that display actually
mounted ([ADR 0043](../architecture/decisions/0043-display-offline-code-fallback.md)). Caching is
network-first, so a screen picks up a new build the moment the server returns and can never be
trapped on an obsolete one.

What that means for you, concretely:

- **Your artifact will be served from cache when a fetch fails.** The bytes are identical and the
  loader still verifies the artifact's declared id and version, so a fallback can never mount
  something the descriptor did not name.
- **Your display cannot render while the network is down.** Mounting requires the descriptor, the
  descriptor is authorization-bearing, and it is never cached — so a device whose access was revoked
  stays revoked, and cached code can never manufacture authorization it no longer has. The screen
  shows Ekklesia's own quiet offline indicator and resolves again by itself when connectivity
  returns.
- **Nothing of yours is cached but code.** Your module's API responses, your realtime stream, and
  every signed object-delivery URL are deliberately never stored. If you want a screen to keep
  showing content through an outage, persisting that content is *your module's* job — this is the
  foundation it would build on, not a substitute for it.

### What a module UI will never own

A module UI consumes platform policy and never redefines it.
Authentication and session establishment, authorization enforcement, organization/platform context,
the containing application shell, top-level routing and mount boundaries, the platform navigation
container, the global theme and design-token contract, platform error boundaries, and
trusted-origin/CORS policy belong to Core and the host application. This is the same boundary module
HTTP routes already live inside: a module mounts routes, but the platform still owns the method
vocabulary, CORS preflight, body ceilings, and permission enforcement.

A module UI also grants no isolation. A module that ships UI is exactly as trusted as one that does
not — see [Security model and deployment trust boundaries](../development/security.md).

### Modules stay flat

Shipping UI creates no parent/child relationship between modules. `video`, `livestream`,
`announcements`, `calendar`, `roster`, and `signage` are peers. The only relationships a module may
express are a genuine module dependency and a genuine capability dependency — both version-ranged,
both meaning *requirement*, never *ownership*.

A Dashboard may later group modules into folders (`Media` holding Video and Livestream, or
`Sunday Production` holding Livestream, Signage, and Video). Those groups are Dashboard
configuration an administrator can reorganize freely. They are not dependencies, they are not
declared in your manifest, and your module must never require one to work correctly.

## Browser contributions

Sometimes another module owns a screen, and *you* own what belongs on part of it. A signage module
owns a timeline; an announcements module knows what an announcement should look like. Neither can
import the other — modules are independently installed, independently versioned peers — and neither
should re-implement the other's job.

A **browser contribution** is the mechanism for exactly that
([ADR 0041](../architecture/decisions/0041-module-browser-contributions.md)): a compiled renderer you
declare for a capability *another* module provides, which that module mounts inside a container it
owns.

```text
signage         provides the capability signage.slide-renderer, and publishes its input contract
announcements   contributes a React renderer for it
signage         mounts that renderer in one timeline slot, updates it, and takes it down
```

### Contributing a renderer

Declare it in your manifest and put the source at the fixed path your contribution id implies:

```json
{
  "contributions": [
    {
      "id": "announcements.signage-slide",
      "version": "1.0.0",
      "capability": "signage.slide-renderer",
      "capabilityRange": "^1.0.0",
      "artifact": "./dist/contributions/signage-slide/index.js"
    }
  ]
}
```

```text
src/contributions/signage-slide/index.tsx   → the contribution's compiled artifact
```

```tsx
import { defineModuleContribution } from "@ekklesia/module-ui-sdk";
import { createRoot } from "react-dom/client";
import styles from "./styles.css";
import { Slide, type SlideInput } from "./Slide.js";

export default defineModuleContribution({
  id: "announcements.signage-slide",
  version: "1.0.0",
  styles,
  mount(container, context) {
    const root = createRoot(container);
    root.render(<Slide input={context.input as SlideInput} />);
    return {
      update(input) {
        root.render(<Slide input={input as SlideInput} />);
      },
      unmount() {
        root.unmount();
      },
    };
  },
});
```

The id is `<your-module-id>.<local-name>`, which is what makes it unique platform-wide without a
registry. Your contribution carries **its own version**, independent of your module's, and the
platform verifies the artifact claims it before mounting — a stale bundle is caught rather than
rendered. `capabilityRange` says which provider versions you work with: if no installed module
provides that capability inside your range, your contribution is simply not published. It is never
mounted and broken.

`pnpm build` compiles it alongside your other artifacts. You configure no paths and no bundler.

### What a contributed renderer receives

Two things: its own id, and the consumer's `input`.

That is the whole context. **No API client, no realtime subscription, no principal, no permissions,
no configuration, no database, no storage, and no credential.** Mounting your renderer grants your
module nothing — server-side authorization is untouched, and everything the renderer needs arrives
through the consumer's input, because the consumer is the party that was authorized to fetch it.

The input is **opaque JSON to the platform**. Ekklesia validates that it is genuinely
JSON-serializable and nothing else: not its shape, not its meaning, not its version. The consuming
module publishes that contract alongside its capability and versions it through its capability
version. Validate what you receive and render a sensible default when it is not what you expected —
you may be running against an older or newer consumer than the one you developed against.

`update` is what lets a long-running screen change content without restarting animations or reloading
media on every tick. Implement it if you can render new input in place; omit it if you genuinely
cannot, and the consumer will unmount and mount you again.

Your renderer mounts in its own isolated root with its own stylesheet, exactly like a module UI
artifact (ADR 0040): your rules cannot reach the consuming module's screen around you, and its rules
cannot reach in.

### Consuming contributions

If *your* module provides a capability other modules can render for, ask the host what was
contributed:

```tsx
const renderers = context.contributions.list("signage.slide-renderer");

const slide = await context.contributions.mount({
  container: slotElement,          // an element your module owns
  contributionId: renderers[0].id,
  input: { headline, seconds },    // your own published contract
});

await slide.update({ headline: next, seconds });
await slide.unmount();
```

You see identity, version, and capability — never a URL. Asking the host to mount by id is what keeps
your module hostable somewhere other than Ekklesia, exactly as `context.api.request("records")` does.

You will only ever see contributions aimed at a capability **your** module provides, and only ones
the server judged compatible. Handle an empty list: a contributor may be absent, disabled, or outside
your compatible range, and that is ordinary rather than exceptional.

You own the input contract completely. Publish it beside your capability, version it with your
capability version, and remember that a renderer written against an older version of it may still be
installed.

## Runtime server definition

The source entrypoint exports one typed runtime definition and does not repeat the static manifest:

```ts
import { defineModuleRuntime } from "@ekklesia/module-sdk";

export default defineModuleRuntime({
  id: "calendar",
  version: "0.1.0",

  register({ capabilities }) {
    capabilities.provide("calendar.events", calendarEvents);
  },

  async start({ capabilities, services }) {
    const people = capabilities.resolve("people.records");
    await services.database.insert(events).values({ id: "seed", title: "First event" });
  },

  async stop() {
    // Release runtime resources here.
  }
});
```

ID and version are intentional build-artifact identity markers and must match the manifest. Core
rejects missing, duplicate, or undeclared capability registrations. A module may resolve only its
own capabilities and the capability dependencies declared in its manifest. The `register` context
contains `moduleId`, capability access, the frozen configuration snapshot, and the HTTP and realtime
declaration registrars, plus `accounts` for a module that declares account events and `scopes` for one
that declares scope types ([Scope directories](#scope-directories-labels-and-containment)) — never live
`services` or storage. `start` and `stop` share one context shape:
capability access, configuration, `services`, storage, a module-scoped realtime publisher, and
`whenOpen` ([`start()` may be a trial](#start-may-be-a-trial)). The same scoped objects are also supplied to the module's HTTP handlers; see
[Database access](#module-database-abi-v1), [Object storage](#object-storage), and
[Realtime state](#realtime-state).

Entrypoint imports must have no top-level side effects. Modules are trusted backend plugins, and ESM
evaluation cannot be rolled back. Keep registration declarative; open resources in `start` and
close them in `stop`.

### The church's time zone

The owner sets one time zone for the installation in Settings → System
([ADR 0142](../architecture/decisions/0142-the-churchs-time-zone.md)). Use it for every time of day your
module shows or works out, so that your module and every other agree. It is the IANA name of a place
(`America/Denver`), ready for `Intl.DateTimeFormat`, or `null` while nobody has chosen one.

On the server, in `start`, `stop` and every handler:

```ts
const timeZone = (await context.services.installation?.timeZone()) ?? null;
```

In your UI, on the Dashboard and on a display:

```ts
const timeZone = context.installation?.timeZone ?? null;
```

- **Ask each time on the server, and don't keep the answer.** The owner can change it while your module
  runs, with no restart and nothing to tell you. Your UI is mounted again with the new one.
- **`null` is an answer.** Core never guesses. Say that the time zone isn't set and that it is in
  Settings → System, and never show a guessed time as the church's. Don't use the viewer's own: they may
  be somewhere else.
- **Both members are optional.** `installation` is absent on a Core that doesn't have it yet, and in your
  UI also when the host couldn't read it just now.
- **If your module has a `timezone` setting of its own,** use it only while the church's is `null` or
  absent. Once the church's is set, it wins. Remove your setting in a later version, once the lowest Core
  you support has this. A new module that requires a Core with it should declare none.
- **Store what the person meant.** For something at a time of day, such as a service at 9:00, keep the
  date and the time as typed, and work out the moment when you need it. A stored moment moves by an hour
  if the rules or the church's time zone change.
- **Work a time out in one place.** PostgreSQL, the server and a browser each have their own copy of the
  time zone rules, and one can be older than another.
- **A failed read** on the server rejects like your own failed query
  (`isModuleDatabaseError`, `MODULE_DATABASE_QUERY_FAILED`).

### `stop()` may run after a partially completed `start()`

If your `start` hook throws, **your own `stop` hook runs first**, ahead of the previously started
modules being rolled back in reverse order. That is deliberate: a hook that opened a connection,
registered a listener, or recorded partial initialization before failing is the only code that knows
how to release it. Write `stop` so it is safe and idempotent about resources it may or may not have
acquired — guard on what you actually took, and never assume `start` completed.

Stop and rollback hooks have finite time: the platform waits at most **10 seconds** per module hook,
then records a timeout and continues with the next module in reverse order. Settle promptly. A hook
that exceeds its deadline is not killed — the platform simply stops waiting for it — but the shared
PostgreSQL pool closes after the bounded stop sequence, so **a timed-out hook cannot rely on
database availability afterwards**, and any late query will fail. The platform cannot undo side
effects your module performed outside its stop hook.

### `start()` may be a trial

When the owner adds, updates, removes or turns on a module in the Dashboard, the server starts every
module, yours included, before it decides that the change stays
([ADR 0143](../architecture/decisions/0143-modules-are-installed-from-the-dashboard.md) §6). If anything
fails, it puts every module's tables back and starts again as before. Nobody is answered until then, so
no request reaches you. What you do in the meantime must not outlive a change that is undone:

| In `start()`, and in what it sets going | |
| --- | --- |
| Read: tables, objects, an account's status | Do it. |
| Write your own tables | Do it. An undone change puts them back. |
| `storage` `put` and `delete`, `relationshipGrants` `grant` and `revoke` | Do them in `whenOpen`. Called earlier, they wait until the change is decided, and then go on. **Never wait for one in `start()`:** the decision comes only after every `start()` has returned, so Core ends such a start after ten seconds and the change is undone. |
| Schedules, queues, clean-ups, messages, calls to an outside service or a device | Begin them in `whenOpen`. |

```ts
  async start(context) {
    await prepareTables(context.services.database);
    const begin = () => {
      timer = setInterval(() => {
        sendReminders(context).catch(() => console.error("Reminders could not be sent."));
      }, 60_000);
    };
    // Absent before Core had it: there, nothing is undone, so begin at once.
    if (context.whenOpen === undefined) begin();
    else context.whenOpen(begin);
  },
```

`whenOpen` returns at once and runs its work once every module has started and the change is decided. On
any other start that is as soon as every module has started. It never runs when the change is undone, so
`stop()` must not expect that it did. Handle errors in the work itself: Core logs only that it failed.
Don't leave a promise that nobody waits for, there or in `start()`: when it fails, the whole server stops.

`start()` can run more than once before a change is decided, for example after a power cut. Write it so
that a second run does no harm.

Core can't see a connection your module opens itself, so this rule is yours to keep. Prove it in your
integration test: start the API with a file `told/closed` in the directory that
`EKKLESIA_MODULE_REQUESTS_DIR` names, wait until it writes `asked/started` there, and check that nothing
went out. Then take the file away, and check that your work begins.

## HTTP routes

A module registers plain Fetch (`Request` in, `Response` out) route handlers during `register`,
through the `http` registrar `ModuleRegistrationContext` provides alongside `capabilities`:

```ts
import { defineModuleRuntime } from "@ekklesia/module-sdk";

export default defineModuleRuntime({
  id: "calendar",
  version: "0.1.0",

  register({ capabilities, http }) {
    capabilities.provide("calendar.events", calendarEvents);

    http.route({
      method: "GET",
      path: "/events/:eventId",
      permission: "calendar.events.read",
      // This route accepts no request body. See the body-size contract below.
      maxBodyBytes: 0,
      async handler(request, context) {
        return Response.json({
          eventId: context.params.eventId,
          principal: context.principal.kind,
        });
      },
    });
  },
});
```

A route definition has exactly five required fields — `method`, `path`, `permission`,
`maxBodyBytes`, `handler` — plus an optional `bodyMode` and an optional `scope`
([Scoped routes](#scoped-routes-and-checking-access-in-your-handler)), and nothing else; an unknown field (a baseline, a mount prefix, CORS/origin policy,
middleware, audit metadata, authentication behavior, or another module's namespace) fails
registration outright rather than being ignored. `method` is one of `GET`, `POST`, `PUT`, `PATCH`,
`DELETE`, always uppercase; there is no `OPTIONS` (the platform owns CORS preflight) and no
wildcard/all-method registration.

### Scoped routes and checking access in your handler

A permission whose declaration accepts scope types (`"scopes": ["example.board"]`, from manifest version
10) can be held for one board and not the others (ADR 0076 §2, §7). Core decides every scoped question with its
one evaluator (ADR 0094); your module says **where the scope comes from**, never who may pass.

**The route's `scope`** says which holders its gate lets in:

| `scope` | The gate lets in | Who narrows it to the resource |
| --- | --- | --- |
| omitted | unscoped holders only (every route written before) | — |
| `{ param: "boardId", type: "example.board" }` | holders at `example.board:<boardId>`, and unscoped holders | the gate; your handler must select by that same parameter |
| `"in-handler"` | holders anywhere | your handler, which **must** call `context.authorization` before answering with success |

It is checked at registration against your own declaration of the permission: a permission that
accepts no scope type (every version 8 or 9 one) cannot have one, `param` must be one of the path's
parameters, and `type` one the permission accepts. Otherwise the module fails to register, with a
`MODULE_ROUTE_SCOPE_*` code.

**`context.authorization`** is on every handler context, bound to the request's principal:

```ts
await context.authorization.check("example.notes.read", { scopes: ["example.board:alpha"] }); // boolean
await context.authorization.require("example.notes.read", { scopes: [scope] }); // throws a 403
const visible = await context.authorization.filter("example.notes.read", rows, (row) => [
  `example.board:${row.board_id}`,
]);
```

- **Your own permissions only**, at scope types they accept; at most 16 scopes per call, and for
  `filter` at most 500 items (`MODULE_AUTHORIZATION_MAX_SCOPES`,
  `MODULE_AUTHORIZATION_FILTER_MAX_ITEMS`).
- **Arguments are strict:**
  - **Options:** absent or exactly `{ scopes }`.
  - **Scopes:** each `<type>:<identifier>` with a non-empty identifier. Spaces and further colons in
    the identifier are fine; `example.board:` is not.
  - **`filter`'s callback** must return a list for every item: `[]` for an item with no scope, never
    `undefined` or `null`.
- **A mistake** makes `check` answer `false`, and `require` and `filter` throw
  `ModuleAuthorizationUsageError` on a development installation. On a production one, `require`
  denies, and `filter` excludes the item (or keeps nothing when the call itself is wrong).
- **Take the scopes from your own stored record** of the resource: the row's board, never a value from
  the request body, query string, or a header. A `param` route is the one place the path names it.
- **Keep existence private.** Answer a resource the viewer may not see exactly as a missing one
  (normally `404`): use `check`, or catch `ModuleAuthorizationDeniedError` from `require`. Uncaught,
  `require`'s denial is Core's `403 AUTHORIZATION_DENIED`.
- **`filter` decides a whole list from one evaluation**, keeping the items in order. An item with no
  scopes is kept only for someone who holds the permission unscoped.
- **An `in-handler` route must complete a check before it succeeds.** **`await`** every call. If the
  handler answers with a status below `400` before a valid `check`, `require`, or `filter` has
  completed, Core replaces the response with `500 MODULE_ROUTE_AUTHORIZATION_UNCHECKED` and logs the
  route.
  - **What never counts:** a call still pending (a missing `await`), a mistaken call, and one whose
    evaluation failed.
  - **What counts:** a completed `check` that answered `false`, and a completed `filter` that kept
    nothing. Answering accordingly is up to you.
- **Check before you change anything.** The guard runs when your handler answers. It does not roll
  back a database write, a realtime publication, or a storage change already made, so a handler that
  changes something completes its authorization first. A completed check is not proof that you used
  it correctly; your error responses must not reveal what the viewer may not see.
- **The guard is a safety net, not a proof.** It catches a call still pending when your handler
  answers. A call you forgot to await that happened to finish while you awaited something else
  passes it, so `await` every call.
- **Prove it in your own tests** with `createModuleAuthorizationRecorder` from
  `@ekklesia/module-sdk`. It validates like Core, answers only after the current task (so a missing
  `await` shows), and its `qualified()` answers the guard's question straight after your handler
  answers. The module CI harness (ADR 0047) will check it too, once it exists.
- **Displays are unchanged.** A display's own restricted permission is unscoped only: it passes an
  unscoped or `"in-handler"` route of a permission it holds, never a `param` route, and a scoped
  `check` of it never allows. A `public` permission is open to a display at any scope, as to anyone.
- **Raise `compatibility.platform`** to the first release that provides `context.authorization`. A
  test that builds a handler context by hand needs an `authorization` (the recorder's).

`templates/module` is the worked example: `GET /boards/:boardId/notes`, `GET /notes`, and
`GET /notes/:noteId`, with their tests (`templates/module/tests/scoped-notes.test.ts`).

### Scope directories: labels and containment

Core stores no hierarchy and no name for your scopes. When it explains someone's access, it asks
your module what a scope is called, and whether the viewer may know it. When an administrator makes
someone a manager of one of your scopes (`core.authorization.roles.assign` or `grants.manage` held at
`example.board:youth`), it asks your module what lies within it. A module whose manifest (version 10 or later)
declares scope types receives `context.scopes` during `register`, and provides one **directory** per
type it declares (ADR 0095):

```ts
register({ scopes }) {
  scopes?.directory("example.board", {
    // One answer per scope, in order: { label } or { hidden: true }.
    async labels({ scopes, viewer, authorization, services }) { /* … */ },
    // Only exactly `true` confirms. Omit it for a flat scope type.
    async contains({ parent, child, services }) { /* … */ },
    // With `contains`: every scope strictly within `parent`, exactly as `contains` confirms them.
    async within({ parent, after, limit, services }) { /* { scopes, more } */ },
  });
}
```

- **Your own types only**, each at most once. A type you do not declare, a second directory for one,
  or one without `labels` fails registration (`MODULE_SCOPE_DIRECTORY_*`). `scopes` is absent on a
  Core that asks no directories, so write `scopes?.`.
- **`labels`** is asked about up to 100 scopes of your type at once (`MODULE_SCOPE_LABEL_MAX_SCOPES`).
  Decide from your own data whether the viewer may know each one. `authorization` is the viewer's
  `check`, `require`, and `filter` on your own permissions, exactly as a handler's: `filter` once over
  every scope asked, rather than one `check` each. A label is plain text, 1 to 120 characters
  (`MODULE_SCOPE_LABEL_MAX_LENGTH`). Anything else, item by item, is read as hidden.
- **`contains`** is asked by Core about a `parent` and a `child` scope, the child always of your
  type. Core asks only about a parent of your own types or of a module you depend on, and never chains
  answers across modules. Answer from your own data, bounded: a walk up must stop.
- **`within`** lists every scope of your type that lies strictly within a `parent`, page by page.
  - **Shape:** `{ scopes, more }` (exactly those keys), at most `limit`
    (`MODULE_SCOPE_WITHIN_MAX_SCOPES`, 100) scopes, continuing after `after`, the last scope of the
    previous page, in an order of your choosing that stays stable. A page with `more` gives at least
    one scope.
  - **Exactly `contains`:** every scope other than `parent` for which `contains` confirms it, no
    more and no fewer, never `parent` itself (even in a cycle), and never one twice. Answer both from
    the same data, and test that they agree for every pair, as the template does: a `within` that
    lists more than `contains` confirms shows a manager rows that every change refuses.
  - **When:** a hierarchical type (one with `contains`) should provide it. `within` without
    `contains` fails registration. A flat type needs neither: only equal scopes cover.
  - **What Core does with it:** it lists what a manager of `parent` covers from the manager's own
    scopes alone, so a listing never depends on what else the person shown holds. `within` only
    proposes: Core asks your `contains` about every parent and scope it lists, one question each,
    before the scope counts. Changes are decided by `contains` too.
  - **When it cannot:** a manager whose scopes your module may claim (your types, and those of
    modules you depend on) gets `503 SCOPE_COVERAGE_UNAVAILABLE` for a listing when:
    - your directory has `contains` but no `within`;
    - `within` fails, times out, or answers malformed;
    - `within` lists a scope your `contains` does not confirm;
    - the request would need more than Core's 32 pages or 64 confirmations.

    Nothing is guessed from the person's holdings.
  - **What Core cannot check:** that `within` listed everything. A scope it omits is simply not
    listed. Test completeness yourself.
- **Bounded and fail closed.** One request's calls share a 2-second deadline
  (`MODULE_SCOPE_DIRECTORY_TIMEOUT_MS`). An error, a rejection, a timeout, or a malformed answer hides
  a label or confirms nothing; it never gives access. A call that times out is abandoned, not
  cancelled, and keeps your database connection until it ends, so keep these queries small.
- **What it decides.** Containment only widens where Core looks for the manager's own sources: a
  manager hands on only what they hold, never management itself, and never for longer than they hold
  it. It is decided when a delegation is made, not again.

`templates/module` is the worked example: boards within boards (module migration `0003_boards`), a
board's name shown to someone who may read its notes there or above it, containment up to 16 levels,
and `within` listing the same boards from the same parent links, with a test that the two agree for
every pair (`templates/module/tests/scope-directory.test.ts`).

**Another module's scope types.** A permission of yours may accept a type of a module you depend on
(ADR 0076 §2). A grant or assignment at it counts only while that module is **installed** and
declares the type: while it is removed, it is inert, and nothing new is given at the type. Disabling
that module changes nothing (ADR 0028). When it returns, what was preserved counts again at once, so
keep a type's scope identifiers stable across compatible releases: an identifier that comes back
meaning something else would carry its old grants with it.

### Relationship grants

A **relationship grant** is access your module gives because of a relationship it owns: being on a
board, a team, or a rota (ADR 0076 §4, ADR 0096). Your module writes the relationship and the grant
**in the same database transaction**, so they commit together or not at all.

**Declare it.** Mark the permission `"relationshipGrantable": true` in your manifest (version 10 or later). Only
your own permissions can be. Core never approves it from your manifest: a new permission's flag waits
until the host operator accepts it (`pnpm permissions:accept-expansion`), which shows it first, and
declaring it later for an existing permission waits the same way. Until then, `grant` is refused with
`not-relationship-grantable`. Withdrawing it takes effect at once: grants you made stay, giving
nothing, until it is accepted again.

**Use it in your transaction.** A module on the Database ABI receives
`context.services.relationshipGrants` (in `start`, `stop`, and every handler), on a Core that provides
it. Pass it the transaction you are in:

```ts
const grants = context.services.relationshipGrants;
if (grants === undefined) return Response.json({ code: "UNSUPPORTED" }, { status: 501 });
await context.services.database.transaction(async (tx) => {
  const row = await tx.query({ text: "INSERT INTO example_board_members … RETURNING id", values });
  const result = await grants.grant(tx, {
    account,                          // the Account's id
    permission: "example.notes.read", // one of yours, approved for relationship grants
    scope: `example.board:${boardId}`, // optional: a scope type the permission declares
    sourceRef: `member:${row.rows[0].id}`, // your key for this relationship
  });
  // Unless Core granted it, throw: the membership rolls back too.
  if (result.outcome !== "granted") throw new MembershipNotChanged(result);
});
```

- **`grant`** answers `{ outcome: "granted", created }` (`created: false` when an effective equal one
  already exists, so a retry is safe), `{ outcome: "refused", reason }` (`permission-suspended`,
  `not-relationship-grantable`, `scope-not-accepted`, or `account-not-found`), or
  `{ outcome: "unavailable" }` (a lock was not had in time: try the whole transaction again later).
  On a refusal or `unavailable`, nothing of Core's was written, and **you** decide whether to commit
  your other work.
- **`revoke`** `({ sourceRef, permission? })` revokes every grant you made under that reference (or
  only that permission's), and answers `{ outcome: "revoked", revoked }` or `{ outcome: "unavailable" }`.
  It is never refused by a rule. **Never commit a removal while its access stays:** unless it answers
  `revoked`, roll the removal back.
- **Anything else throws** `ModuleRelationshipGrantError` (`isModuleRelationshipGrantError`):
  `MODULE_RELATIONSHIP_GRANT_REQUEST_INVALID` (a malformed request, or a permission that is not
  yours), `MODULE_RELATIONSHIP_GRANT_TRANSACTION_INVALID` (not your own open transaction, see below),
  or `MODULE_RELATIONSHIP_GRANT_FAILED`. Let it reject your transaction.
- **The transaction** must be one you are in: `database.transaction`'s, a savepoint in it, or the
  transaction an account event handler receives. Not `database` itself, not a finished one, and
  only while it is `read committed` and read-write: not opened `repeatable read`, `serializable`,
  or `readOnly`, nor changed to one of those in SQL (`SET TRANSACTION …`, or a read-only
  savepoint). Core checks what the transaction is when you call, not how it began. And with nothing
  of yours in flight through it (await each call). A savepoint that rolls back undoes the grant with it.
- **Keep the transaction short afterwards.** A grant holds locks until your transaction ends; a long
  one delays the platform's startup comparison and the operator's recovery.
- **Your reference** is 1 to 128 characters, no control characters, no surrounding whitespace. Core
  keeps it under your module's namespace, so another module's reference never collides, and never
  records, logs, or shows it. Use something stable, like the relationship row's id.
- **No expiry.** A relationship grant lasts until you revoke it. When an Account is deleted, Core
  deletes its grants; remove your own rows from your account event handler.
- **Never delegable.** A relationship grant lets its holder use the permission, never hand it on.

`templates/module` is the worked example: a board's members (module migration `0004_board_members`),
added and removed with their grants of `example.notes.read` at the board, the removal rolled back
when the revocation cannot complete (`templates/module/tests/board-members.test.ts`, and through Core
on real PostgreSQL, `apps/api/tests/module-relationship-grants.integration.ts`).

### Two routes may not both match one request path

Within one module and one HTTP method, two route patterns must never be able to match the same
request path. `/events/:id` and `/events/new` can — `/events/new` matches both — and that pair is
rejected during registration with `MODULE_ROUTE_OVERLAP`. So are `/events/:id/edit` against
`/events/new/:action`, and `/a/:left/c` against `/a/b/:right`. Two identical shapes, including paths
differing only in parameter name (`/events/:id` and `/events/:eventId`), keep the existing
`MODULE_ROUTE_DUPLICATE` result.

This is rejected rather than resolved by a "static beats parameter" rule because the routes may
carry *different permissions*, and letting declaration order decide which one guards `/events/new`
would make a permission policy depend on the order lines appear in your `register` hook. A rejected
registration publishes **none** of that module's routes or capabilities and runs no start hook, so
the failure is loud at startup rather than subtle at request time.

Still perfectly legal: two different static literals (`/events/new` and `/events/archive`),
different segment counts (`/events/:id` and `/events/:id/edit`), the same path under different
methods, and the same local path in two different modules — each module has its own
platform-owned mount prefix. Declaration order among disjoint routes is preserved exactly.

### Route parameters are decoded, untrusted input — validate them yourself

`context.params` holds the router's **decoded** path values. Decoding is not validation, and the
fact that your *declared* path passed the platform's path grammar says nothing about what a caller
may *send*. A single encoded segment routinely carries characters no declared path could:

| Request segment | `context.params` value |
| --- | --- |
| `%2F..%2Fadmin` | `/../admin` |
| `a%5Cb` | `a\b` |
| `a%00b` | `a`, NUL, `b` |
| `a%0D%0Ab` | `a`, CR, LF, `b` |
| `1%3B%20drop` | `1; drop` |
| `%C3%A9v%C3%A9nement` | `événement` |

**Validate every parameter you use against your own exact domain grammar** — a UUID, slug, date,
numeric identifier, or whatever your module owns — before any database, filesystem, command,
identifier, or other side-effecting use, and reject a missing, repeated, malformed, or semantically
invalid value with your own sanitized response:

```ts
const eventId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

async handler(request, context) {
  const id = context.params.eventId;
  if (id === undefined || !eventId.test(id)) {
    return Response.json({ code: "INVALID_REQUEST" }, { status: 400 });
  }
  // ...only now is `id` safe to use as a domain identifier.
}
```

Re-encoding the value, or a decode/re-encode round trip, is **not** a substitute for that check. The
platform deliberately supplies no generic parameter validator: your parameters are your domain
types, and one platform-wide pattern would either reject legitimate values or approve meaningless
ones. The platform continues to own authentication, authorization, `Origin`, CORS, body limits,
cache behavior, and uncaught-handler sanitization, and permission enforcement always completes
before your handler runs — an unauthorized caller can never reach your validation at all.

### Request bodies: `maxBodyBytes` and `bodyMode`

`maxBodyBytes` is a conscious, required request-body contract, not an optional or defaulted field:
`0` means the route accepts no body at all, and a non-empty declared (`Content-Length`) or streamed
body is rejected before the handler ever runs; any other value is the exact maximum number of bytes
accepted. A negative, non-integer, non-finite, or over-ceiling value fails registration with
`MODULE_ROUTE_MAX_BODY_BYTES_INVALID`.

`bodyMode` chooses how that body reaches you, and therefore which ceiling applies
([ADR 0042](../architecture/decisions/0042-bounded-streaming-request-bodies.md)):

| `bodyMode` | Ceiling | What the platform does |
| --- | --- | --- |
| `"buffered"` (default) | 1 MiB | Reads and counts the whole body **before** your handler runs |
| `"streamed"` | 32 MiB | Counts bytes **as you consume them**, and never materializes the body |

```ts
http.route({
  method: "POST",
  path: "/slides",
  permission: "signage.slides.write",
  maxBodyBytes: 33_554_432,
  bodyMode: "streamed",
  async handler(request, context) { /* read request.body as a stream */ },
});
```

Omitting `bodyMode` means `buffered`, which is what every route written before this existed meant.

**Memory.** In `buffered` mode the platform holds at most your declared allowance, which is why that
ceiling is small and why `await request.json()` is safe there. In `streamed` mode the platform holds
nothing: read `request.body` as a stream. Calling `request.arrayBuffer()` on a streamed route works
but throws away the entire point — you have just buffered 32 MiB yourself.

**Streaming.** A declared `Content-Length` over your limit is refused synchronously, before
authorization and before a byte is read. Otherwise the platform counts what actually arrives, so a
misleading or absent `Content-Length` bounds nothing.

**A `413` can arrive after your handler starts.** This is the one consequence of `streamed` mode you
must design for. When the running total passes your limit the stream errors, the source is cancelled,
and the platform replaces your response with the sanitized `413` — even if you caught the error and
answered anyway. If you persist as you read, write to a temporary key and commit only once the read
completes; the platform cannot do that for you, because only your module knows what a partial write
means to its own data.

**Timeouts.** Body reading is bounded by the server's own header and request timeouts, not by a
per-route setting. A slow upload is a slow request, and the platform has one answer for that.

**One file per request.** 32 MiB is the platform's absolute ceiling in every mode — there is no
unbounded option anywhere in the contract. A UI uploading twenty images issues twenty individually
bounded requests; nothing here can express a 500 MiB aggregate upload, deliberately, because one bad
byte in one would waste everything already sent.

Every rejection uses the identical sanitized `413 {"code":"REQUEST_BODY_TOO_LARGE"}` contract every
other body-consuming route in the platform uses — see
[API](../development/api.md#request-body-limits).

`path` is local to the module, never the path a caller actually sends. The platform alone owns the
production mount prefix, `/api/v1/modules/<module-id>`: `"/"` is the module's own root, `"/events"`
means `/api/v1/modules/calendar/events`, and `"/events/:eventId"` is a parameterized route using the
same `:name` syntax a caller's request is matched against. A canonical path begins with `/`, a
non-root path never ends with `/`, and every segment is either a lowercase kebab-case static segment
or one `:parameterName` segment — no empty or repeated slashes, no query string or fragment, no
backslash or percent-encoding, no dot segments, and no wildcard/catch-all segment. A malformed path
is rejected outright, never silently normalized.

Every route — including a route meant to be publicly reachable — names exactly one `permission` the
owning module's own manifest declares; there is no way to register an unprotected, no-permission
route. A module cannot supply a baseline directly: the permission's trusted `public`, `authenticated`,
or `restricted` baseline always comes from the composed platform registry, exactly like any other
enforcement decision. Public access is therefore expressed by referencing a permission whose manifest
declaration has `baseline: "public"`, never by omitting a permission. A module may only reference a
permission its own manifest declares — never a Core-owned permission, and never another module's —
so it can never gate a route behind authority it does not itself own. The same local path may be
registered under more than one method, but registering the same module twice under the identical
method and path (or two paths that are identical once every parameter is treated as an anonymous
placeholder, such as `/events/:eventId` and `/events/:id` under `GET`) fails as a duplicate route.

The handler receives the standard `Request` plus a context of exactly `moduleId`, the caller's
already-authorized `EkklesiaPrincipal`, immutable decoded path parameters, `services`, the module's
frozen configuration snapshot, scoped storage, and scoped realtime publisher. It never receives an
authorization store, grant/platform-owner state, jobs, a framework-specific request context, or a
raw Better Auth session. Secret configuration exists only when the module explicitly declared that
key and the deployment supplied it; Core never serializes it. The full query string remains
available through `Request.url`; there is no separate query or body abstraction.

Core defines, validates, and collects routes into `StartedModuleRuntime`'s immutable route
snapshot — it never invokes a handler itself. `apps/api` mounts that exact snapshot into production
at startup, under the `/api/v1/modules/<module-id>` prefix described above: every route is enforced
through the identical `requirePermission` middleware Core's own routes use, a state-changing method
(`POST`/`PUT`/`PATCH`/`DELETE`) additionally requires a trusted `Origin` before authorization ever
runs, and a handler that throws, rejects, or returns something other than a `Response` becomes a
fixed, sanitized `500 {"code":"MODULE_HANDLER_FAILED"}` — never the caught value, a stack, the
route's path, its permission id, or the module id. The platform remains the sole owner of CORS and
caching for every module route: a handler-supplied CORS-control header is stripped, and every
module response is forced to `Cache-Control: no-store` with `Vary: Origin, Cookie` (in addition to
any of the handler's own legitimate `Vary` values) until a dedicated cache-policy contract exists —
deliberately conservative, since even a public-baseline handler still receives an authorized
principal and may personalize its response. See [API](../development/api.md#module-http-routes) for
the full production mounting, enforcement, and error-response contract.

## Realtime state

Realtime is a small state-delivery contract, not a broker. Declare each module-local channel during
`register`, using one permission owned by the same module:

```ts
export default defineModuleRuntime({
  id: "announcements",
  version: "0.1.0",

  register({ realtime }) {
    realtime.channel({
      channel: "state",
      permission: "announcements.slideshow.view",
    });
  },

  start({ realtime }) {
    realtime.publish("state", {
      mode: "on",
      currentSlide: 0,
      previousSlide: -1,
      slides: [],
    });
  },
});
```

Channel names are flat lowercase kebab case, at most 48 characters. There are no global topics,
wildcards, rooms, broker addresses, or module-id arguments: Core closes the registrar and publisher
over the module identity, so a cooperating module cannot accidentally publish into another module's
channel. A module may declare at most 16 channels. Each payload must be plain, finite JSON no larger
than 64 KiB after UTF-8 serialization; functions, class instances, sparse arrays, accessors,
non-finite numbers, cycles, and `toJSON` conversion are rejected with fixed errors.

Every declared channel must receive an initial publication before that module's `start` completes.
Core captures that latest state atomically when a subscriber is installed, then supplies later
publications with a monotonically increasing per-channel sequence. This avoids a separate
GET-then-subscribe race. State is ephemeral and best effort: Core keeps no history, restart resets
the sequence, and reconnect receives a fresh authoritative snapshot instead of replay. A slow client
never blocks `publish`; each subscription retains only the newest pending publication, so
intermediate updates may be coalesced. There are at most 100 subscribers per channel.

In browser UI, subscribe through the host context rather than opening a transport yourself:

```ts
const subscription = context.realtime.subscribe<SlideshowState>("state", {
  onSnapshot(state, sequence) {
    replaceSlideshow(state, sequence);
  },
  onUpdate(state, sequence) {
    replaceSlideshow(state, sequence);
  },
  onStatus(status) {
    showConnectionStatus(status);
  },
  onError(error) {
    showSafeRealtimeError(error.code);
  },
});

return () => subscription.close();
```

The public UI vocabulary contains no SSE, WebSocket, Socket.IO, URL, cookie, token, origin, or retry
setting. Ekklesia currently implements it with credentialed Server-Sent Events and native browser
reconnect; a standalone host can implement the same interface differently. The host-generated
endpoint is always scoped to this module, and the server performs the channel's normal permission
check before subscribing. Ekklesia closes each stream after five minutes so reconnect rechecks the
session and permission. Client permission hints remain presentation-only.

On shutdown, Core refuses new subscribers and closes existing subscriptions before HTTP drain, while
letting requests already in flight finish publishing. Reverse-order stop then disables each module's
publisher immediately before that module's own stop hook. Call `close()` during UI unmount as well;
it is synchronous and idempotent. Direct object-delivery URLs are opaque strings in a payload and are
forwarded unchanged.
Realtime does not make those bearer URLs live longer, refresh them, or authorize them. Ekklesia's
authenticated display host consumes the same interface unchanged; public/device identity, durable
replay, multi-node fanout, and client-to-server commands remain future work. See
[ADR 0032](../architecture/decisions/0032-native-module-realtime-transport.md) and
[ADR 0033](../architecture/decisions/0033-display-kiosk-host-contract.md).

## Drizzle schema definition

A module with tables keeps the generator-facing declarations in `src/schema/tables.ts`:

```ts
import { integer, pgTableCreator, text } from "drizzle-orm/pg-core";

const moduleTable = pgTableCreator((localName) => `calendar_${localName}`);

export const events = moduleTable("events", {
  id: integer("id").primaryKey(),
  title: text("title").notNull()
});
```

The production schema entrypoint in `src/schema/index.ts` turns those same objects into the plain
schema metadata an ABI-v1 module declares:

```ts
import { moduleDrizzleSchemaMetadata } from "@ekklesia/module-database/drizzle";
import { events } from "./tables.js";

export { events } from "./tables.js";

export default moduleDrizzleSchemaMetadata("calendar", { events });
```

A module without an ORM declares the same metadata directly with `defineModuleSchemaMetadata` from
`@ekklesia/module-database`. A legacy-v8 module's schema entrypoint default-exports
`{ moduleId, tables }` with the Drizzle table objects themselves.

The prefix callback converts the module ID to a snake-case namespace and prefixes every local table
name. Here the physical PostgreSQL name is `calendar_events`; `care-team` plus `members` becomes
`care_team_members`. Local names must be lowercase snake case, and the complete physical identifier
must not exceed 63 characters. `createModuleTable` from `@ekklesia/module-database/drizzle` provides
the same convenience; Core validates built metadata independently of either helper.

Schema definitions use PostgreSQL tables in the platform-managed default/public schema. They must
be side-effect-free: do not connect to a database, read configuration, or perform I/O during import.
The `moduleId` is an ownership marker and must match the static manifest. Export physical base
tables, never query aliases.

Foreign keys may reference self or another exported table from the same module. They may not target
another module or an omitted private table. Every source column must belong to the declaring table,
and all columns in a compound target must belong to the same exported target table. Modules must
never import another module's tables, columns, relations, schema entrypoint, or migration files.
Store opaque identifiers and integrate through public capabilities, events, or APIs instead.

## Drizzle migrations

Module migrations use the stable Drizzle Kit `0.31.10` PostgreSQL format. Pin that exact version in
the module, set `migrations.prefix` to `index`, and generate from the module's own source schema:

```ts
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema/tables.ts",
  out: "./drizzle",
  migrations: { prefix: "index" },
  breakpoints: true
});
```

Keep `tables.ts` limited to Drizzle declarations so the stable generator can load it without
executing the ESM module wrapper. For an ABI-v1 module, `src/schema/index.ts` remains the production
compiled schema entrypoint and converts those same table objects to plain metadata with
`moduleDrizzleSchemaMetadata`; tables are not declared twice. A legacy-v8 module continues to export
them as `{ moduleId, tables }` while that facade exists.

Run the module's `migration:generate` script with a lowercase snake-case name, review the generated
SQL and snapshot, and add the matching entry to `drizzle/meta/_ekklesia.json`. Every entry must
explicitly declare either `{"mode":"none"}` or
`{"mode":"approval-required","reason":"..."}`. Do not add an `approved` flag; approval will be
supplied by an external Core-owned provider and bound to module ID, identity, and checksum.

Migration identities are `<module-id>:<generated-tag>`. Core preserves Drizzle journal order inside
each module and dependency-first discovery order between modules. It calculates SHA-256 from the
exact SQL bytes, so changing whitespace or line endings changes the checksum. Never edit an
already-applied migration: Core compares the current exact checksum and metadata with its fixed
PostgreSQL history and refuses changed, missing, unknown, or out-of-prefix entries. Add a new forward
migration instead. Downgrade and uninstall migrations are not supported.

A module may migrate only its own objects. SQL is intentionally treated as opaque: offline
validation checks the artifact and metadata contract but cannot prove SQL ownership or classify
destructive behavior. Review those properties explicitly. Core is the only migration executor. It
follows Drizzle's exact `--> statement-breakpoint` delimiter and never naively splits semicolons or
falls back to non-transactional execution.

Core refuses, before anything commits, a module's migrations that (ADR 0084, phase P3):

- **control the transaction:** `COMMIT`, `ROLLBACK`, `BEGIN`, `SAVEPOINT`, `PREPARE TRANSACTION`, and
  the like, even inside a `DO` block. Core runs all pending migrations in one transaction, and each
  migration's text inside PL/pgSQL `EXECUTE`;
- **change any of Core's objects,** even if they undo the change before they end. That includes a
  foreign key to a Core table (ADR 0074), and an index, trigger, policy, rule, or child table on one;
- **create an object that would run with the database owner's privileges:** a `SECURITY DEFINER`
  function, a rule, a view without `security_invoker`, a materialized view, an operator, a cast, an
  aggregate, a domain, a function not named with your module's table prefix, or a deferrable
  constraint trigger (it would run at commit). A deferrable foreign key is fine.

Your own tables, indexes, sequences, constraints, enum and composite types, `security_invoker`
views, and `SECURITY INVOKER` functions and triggers named with your prefix are allowed. The error
names your module, and the whole run rolls back. [Database roles](../development/database-roles.md)
lists every rule. These checks are not a sandbox: data changes are not checked, and your migrations
remain trusted SQL.

## Module Database ABI v1

The stable database boundary is Module Database ABI v1: SQL text, ordered bound values, an explicit
row mode, low-level PostgreSQL result values, and callback-scoped transactions. ORM objects never
cross it. A manifest version 8 module opts in with `"database": { "abi": 1 }`; omitting `database`
selects the temporary legacy facade. “Legacy” here describes that facade, never a version 7
manifest. Core selects the service from the validated manifest and gives each ABI module its own
executor, reused by that module's lifecycle hooks and route handlers.

A Drizzle module imports the optional adapter subpath and declares its own exact compatible
`drizzle-orm` dependency. The adapter's peer range (`>=0.45.2 <0.46.0`) describes adapter API
compatibility; it is not a Core or platform compatibility range:

```ts
import { moduleDrizzle } from "@ekklesia/module-database/drizzle";
import { defineModuleRuntime } from "@ekklesia/module-sdk";
import * as schema from "./schema/tables.js";

export default defineModuleRuntime({
  database: { abi: 1 },
  id: "calendar",
  version: "0.1.0",
  async start({ services }) {
    const db = moduleDrizzle(services.database, { schema });
    const events = await db.select().from(schema.events);
  },
});
```

The repeated runtime discriminator is what gives lifecycle and route-handler code the exact
`ModuleDatabaseExecutor` type instead of a legacy-or-ABI union. Core still chooses from the static
manifest and refuses startup when the runtime discriminator disagrees with it; neither contract can
silently receive the other service.

Drizzle compiles SQL and parameters before calling the ABI. The adapter always requests positional
(`rowMode: "array"`) results, gives those rows back to Drizzle in column order, and Drizzle applies
the module's own column decoders for bigint, numeric, dates/timestamps, JSON, byte arrays, nulls, and
supported arrays. This also makes joins with duplicate PostgreSQL column names unambiguous. Core
never imports this adapter and has no dependency on the module's Drizzle version. The adapter surface
is deliberately limited to `select`, `insert`, `update`, `delete`, and `transaction`; returning,
joins, and SQL expressions come from those normal Drizzle builders.

`db.transaction(callback)` maps to the ABI transaction callback. The callback receives another
Drizzle-facing database backed by the scoped ABI executor; a nested `.transaction()` maps to the
ABI's `savepoint` callback. Callback values and errors propagate, Core remains authoritative for
commit/rollback and escaped-scope behavior, and the adapter adds no retries or transaction-control
SQL.

Drizzle wraps execution failures in `DrizzleQueryError`. Recover the stable sanitized ABI error by
shape instead of using a PostgreSQL error instance, parsing a message, or reading `.cause.code`:

```ts
import { findEkklesiaDatabaseError } from "@ekklesia/module-database";

try {
  await db.insert(schema.events).values(event);
} catch (error) {
  const databaseError = findEkklesiaDatabaseError(error);
  if (databaseError?.sqlState === "23505") {
    // Handle a uniqueness conflict.
  }
}
```

Modules that do not want Drizzle use the package's ORM-neutral tag. Every interpolation is one bound
value; v1 deliberately provides no dynamic-identifier or trusted-fragment escape hatch:

```ts
import { sql } from "@ekklesia/module-database";

const statement = sql`
  SELECT id, title
  FROM calendar_events
  WHERE id = ${eventId}
`;

const result = await executor.query({ ...statement, rowMode: "object" });
```

The tag does not stringify values. Unsupported values pass through unchanged and the ABI executor
rejects them; strings containing quotes or SQL syntax always remain parameters.

ABI modules also export plain schema metadata rather than Drizzle objects. Drizzle users can derive
it on the module side; raw-SQL modules can write the same inert shape directly:

```ts
import { moduleDrizzleSchemaMetadata } from "@ekklesia/module-database/drizzle";
import * as tables from "./tables.js";

export default moduleDrizzleSchemaMetadata("calendar", tables);
```

The result is `{ moduleId, tables: [{ name, foreignKeys: [{ table }] }] }`. Core validates table
prefixes, duplicates, and same-module foreign-key targets from those strings and never inspects an
ABI module's ORM objects.

The canonical module template declares ABI v1, uses the module-side Drizzle adapter, and exports
plain schema metadata derived with `moduleDrizzleSchemaMetadata`. Its Module Package v1 still
bundles Drizzle, but carries no `transitional.databaseRuntime`: that version belongs to the module,
not Core.

## Legacy database access

> **New modules use [Module Database ABI v1](#module-database-abi-v1).** Core still serves the
> legacy facade described here for its deprecation window
> ([ADR 0050](../architecture/decisions/0050-module-database-abi-v1.md)), so existing legacy modules
> keep running. But the Module SDK no longer exposes the facade's type
> ([ADR 0053](../architecture/decisions/0053-standalone-module-development-packages.md)): built
> against the current SDK, a module that declares no database sees `services.database` as `never`,
> and the example below no longer typechecks. Migrate to ABI v1 rather than reaching for the type
> elsewhere.

For a version 8 manifest that omits `database`, `context.services.database` — available in `start`, `stop`, and every authorized route handler,
never in `register` — is a `ModuleDatabase`: a typed Drizzle query surface over exactly `select`,
`selectDistinct`, `selectDistinctOn`, `insert`, `update`, `delete`, `execute`, and `transaction`,
preserving Drizzle's own table-aware argument and result inference. It is the platform's only
supported way for module code to reach PostgreSQL:

```ts
import { defineModuleRuntime } from "@ekklesia/module-sdk";
import { events } from "./schema/tables.js";

export default defineModuleRuntime({
  id: "calendar",
  version: "0.1.0",

  register({ http }) {
    http.route({
      method: "GET",
      path: "/events",
      permission: "calendar.events.read",
      maxBodyBytes: 0,
      async handler(_request, context) {
        const rows = await context.services.database
          .select({ id: events.id, title: events.title })
          .from(events);
        return Response.json(rows);
      },
    });
  },
});
```

Import your module's own table objects (`src/schema/tables.js` — the same declarations
[Drizzle schema definition](#drizzle-schema-definition) already covers) exactly as you would with
an independently constructed Drizzle instance; the only difference is that `services.database`,
not a client you built yourself, executes the query. Never:

- Construct a `Pool`, a `Client`, or a Drizzle instance in module code.
- Read `DATABASE_URL` or any other connection configuration.
- Access `$client`, a session, or a dialect object — `ModuleDatabase` exposes none of them, and not
  merely at the type level: the constructed facade physically has no such property.
- Stash `services` (or `services.database`) in a module-global variable. The platform provides the
  identical object directly to `start`, `stop`, and every authorized handler; there is nothing to
  cache.
- Run or generate a migration from `register`, `start`, `stop`, or a route handler. Schema and
  migration changes remain [explicit deployment work](#drizzle-migrations) — generate, review,
  commit, and apply them the same way as any other module migration, *before* starting code that
  depends on the new shape. Nothing in discovery, registration, or startup infers a schema or
  creates a table automatically.

A handler's database error is sanitized through the same `500 {"code":"MODULE_HANDLER_FAILED"}`
boundary as any other handler failure (see [HTTP routes](#http-routes)) — there is no separate,
database-specific error contract. Catch a failure yourself if your route should return something
more specific; an uncaught one is sanitized automatically.

`ModuleDatabase` is an integration boundary for trusted, compiled backend module code, not a
sandbox: it exists so your module never has to construct or configure a PostgreSQL connection
itself, not to defend against malicious code, since a module already runs arbitrary code in this
process. It provides no tenant isolation and does not stop your own code from querying a table it
imports; `execute` in particular lets trusted code run arbitrary SQL, exactly as every other
operation already lets it construct arbitrary queries. Keep querying only your own module's tables
— the same convention [Drizzle schema definition](#drizzle-schema-definition) already establishes
for imports, just extended to runtime queries. See
[API](../development/api.md#module-database-access) for how `apps/api` composes and wires the
facade, and [ADR 0016](../architecture/decisions/0016-module-database-access.md) for the complete
design.

## Discovery and lifecycle

From the repository root, run:

```bash
pnpm install
pnpm modules:validate
pnpm migrations:validate
pnpm doctor
pnpm migrations:plan
pnpm verify
```

`pnpm modules:validate` builds the workspace and then atomically validates every installed module,
from the checkout's `modules/` or from `EKKLESIA_MODULES_DIR` when it is set.
It rejects malformed manifests, duplicate IDs or package names, version mismatches, incompatible
platform or SDK ranges, missing required modules or capabilities, incompatible installed
dependencies, cycles, and missing, escaping, or non-JavaScript server or schema entrypoints.
Missing optional dependencies are allowed. Valid modules are ordered dependency-first with stable
identifier sorting.

After complete static discovery succeeds, validation loads optional schema entrypoints
dependency-first and rejects invalid definitions, unnamespaced or duplicate tables, custom
PostgreSQL schemas, and foreign keys outside the owning module. The aggregate is published only when
every schema is valid. This slice does not connect to PostgreSQL or execute migrations.

`pnpm migrations:validate` performs complete static discovery first, then reads every declared
migration directory without importing module code or connecting to PostgreSQL. It validates native
Drizzle journals and snapshot chains, Ekklesia policy metadata, ordering, inventory, paths, and
checksums atomically. Its concise report lists every installed module and migration in deterministic
order.

With `DATABASE_URL` set through the uncommitted root `.env`, `pnpm migrations:plan` performs a
read-only applied-history comparison. The plan can become stale. `pnpm migrations:apply` is a
separate, explicit database mutation: Core acquires its bounded session advisory lock, rereads and
validates history, preflights the whole destructive-approval set, and applies all pending modules in
dependency-first order in one transaction. If a later migration fails, every schema and history
change from that invocation rolls back; migrations committed by an earlier invocation remain.

An `approval-required` migration needs an approval from an external provider matching its module
ID, exact identity, and exact checksum. Module metadata cannot grant approval, and there is no
wildcard, force, or approve-all option. The default developer command supplies no approvals and
therefore refuses destructive pending migrations.

Runner behavior is unit-tested through a narrow database port. The separate
`pnpm test:migrations:integration` command now exercises the production adapter against disposable
PostgreSQL, including DDL rollback, advisory-lock contention, history behavior, approvals, and
sanitized failures. It remains outside the Docker-free `pnpm verify` gate; see the
[testing guide](../development/testing.md).

`pnpm modules:enable -- --module <id>` and `pnpm modules:disable -- --module <id>` record the
platform's enablement decision for one installed module. They read `DATABASE_URL`, run the same
manifest-only discovery every other command does (so a module this deployment cannot see is refused),
write one row, and start nothing. The change takes effect at the next `pnpm api:start`. These exist
so a module that breaks startup can be turned off without the API — the HTTP lifecycle API is served
by the process such a module takes down.

`pnpm doctor`'s `object-storage.integration` check reports whether a storage provider is configured
and reachable, and `object-storage.bindings` lists which modules require storage and where each
logical bucket is bound. Neither prints a credential. A module requiring storage on an installation
with none configured makes the bindings check fail with a remediation line; a provider that is merely
unreachable is a warning, because modules already running are unaffected. A provider whose settings
are structurally invalid is a blocking failure, reported as a sanitized code — the runtime refuses to
start on the same input.

`pnpm doctor`'s `modules.configuration` check reports whether each installed module's configuration
would let it run, naming the offending key when it would not. It prints **no configuration values** —
secret or otherwise — only counts, keys, and reasons.

Both checks evaluate the same host configuration the runtime receives: Doctor and the API executable
map one deployment environment through the same loader, so a bucket the platform would bind is never
reported unbound, and a module secret the deployment has set is never reported missing.

`pnpm doctor` builds first and presents the same production discovery results as a concise,
read-only dashboard. It lists discovered module IDs and versions in dependency order, reports
schema and migration counts, and shows safe migration identities with truncated checksums. Schema
discovery imports the compiled schema-definition entrypoint, so its no-I/O and no-configuration
contract still applies. Doctor does not import or start module server entrypoints, apply migrations,
or exercise runtime hooks; lifecycle behavior remains covered by automated tests. PostgreSQL
planning is skipped when `DATABASE_URL` is absent, and object storage is skipped until Core has a
production storage integration. Its `modules.lifecycle` check reports which installed modules are
enabled and which cannot run — also skipped without `DATABASE_URL`, since enablement is stored in
PostgreSQL. A deliberately disabled module is a pass with a detail line; an *enabled* module that
cannot run (blocked by a disabled required dependency) is a warning, because that is the anomaly. A skip or pending migration is visible as `READY WITH WARNINGS`,
not misreported as a successful check.

## Configuration

Your module declares what it needs configured in `ekklesia.module.json`, and receives it as a frozen,
already-validated snapshot ([ADR 0029](../architecture/decisions/0029-module-configuration-and-secrets.md)).

```json
"configuration": [
  { "key": "slideSeconds", "type": "integer", "default": 7, "minimum": 1, "maximum": 600,
    "description": "How long each slide is shown." },
  { "key": "bucket", "type": "string", "required": true, "minLength": 1, "maxLength": 63 },
  { "key": "storageCredential", "type": "secret", "required": true }
]
```

```ts
export default defineModuleRuntime({
  id: "announcements",
  version: "1.0.0",
  start({ config }) {
    const slideSeconds = config.getInteger("slideSeconds");
    const bucket = config.getString("bucket");
    const credential = config.getSecret("storageCredential");
  },
});
```

**Never read `process.env`, and never query a platform table for a setting.** `context.config` is the
whole contract. It has no module id but your own, no environment access, and no way to reach another
module's values — which is exactly what keeps your module runnable under a future standalone host
that stores configuration somewhere else entirely.

### The types you may declare

| type | constraints | notes |
| --- | --- | --- |
| `string` | `minLength`, `maxLength` | |
| `integer` | `minimum`, `maximum` | |
| `boolean` | — | |
| `enum` | `values` (1–32, unique) | |
| `url` | — | absolute `http:`/`https:` only |
| `secret` | — | deployment-supplied; no `default` |

No nested objects, arrays, or regular expressions. If you need structured data, own a table for it
(see [Database access](#module-database-abi-v1)).

### Defaults, required, and the difference

Give a `default` to anything with a safe one — a slide duration, a poll interval. Mark `required`
only what genuinely has no safe default, like a bucket name. A key cannot be both: a key with a
default can never be missing.

**A `secret` can never have a default.** A checked-in default credential is a leaked credential, and
the contract has no field to put one in.

If a `required` key has no value when the platform starts, your module is **not started** — it is
reported `blocked` with a structured reason naming the key, and its dependents are blocked too. Your
`start` hook never runs and never has to defend against missing configuration.

### Where values come from

Ordinary values are stored by the platform and set through
`PUT /api/v1/module-configuration/<module-id>` (there is no settings UI yet).

Secrets are **supplied by the deployment and never stored by Ekklesia**, because Ekklesia has no
encryption at rest. In an Ekklesia deployment an operator sets
`EKKLESIA_MODULE_SECRET__<MODULE_ID>__<KEY>`. You never write that name anywhere — you call
`config.getSecret("storageCredential")`.

### Reading values

Every accessor returns `T | undefined` and fails closed: an undeclared key, a key of a different
declared type, and an absent optional value are all `undefined`. For a `required` key, or one with a
`default`, the platform guarantees a value exists by the time your code runs.

```ts
config.getString(key);   config.getInteger(key);  config.getBoolean(key);
config.getEnum(key);     config.getUrl(key);      config.getSecret(key);
config.get(key);         config.has(key);         config.keys();
```

The same frozen object reaches `register`, `start`, `stop`, and every authorized route handler, so
two parts of your module can never disagree about a value.

### Configuration is not runtime state

```text
slideDurationSeconds = 7     configuration  — an operator sets it, it survives restarts
currentSlide = 4             domain state   — your module owns it
mode = "off"                 domain state   — your module owns it
```

Configuration is **immutable for the life of the process**: a change takes effect at the next restart,
and the API tells the operator so. If a value must change *without* a restart — a display toggle
flipped mid-service, say — that is telling you it is domain state, not configuration. Store it in your
own table and expose it through your own route.

### Never put infrastructure in your configuration

Declare the **bucket** you need, not an S3 endpoint, region, and access key. Endpoints and credentials
for shared infrastructure are the platform's to supply; if every module configured its own, the
eventual platform storage service would arrive to find a dozen competing endpoint settings in
production. (Core has no storage service yet — see
[ADR 0029](../architecture/decisions/0029-module-configuration-and-secrets.md) for the boundary this
leaves room for.)

### Never ask whether you are enabled

Configuration tells you *how to behave*, never *whether to run*. Whether your module runs is its
host's decision, described next.

## Object storage

Declare the logical buckets you need in `ekklesia.module.json`, and read and write them through
`context.storage` ([ADR 0030](../architecture/decisions/0030-host-provided-module-object-storage.md)).

```json
"storage": {
  "buckets": [
    { "id": "announcement-assets", "description": "Slide images an operator uploads." }
  ]
}
```

```ts
export default defineModuleRuntime({
  id: "announcements",
  version: "1.0.0",
  register({ http }) {
    http.route({
      method: "GET",
      path: "/assets/:key",
      permission: "announcements.assets.read",
      maxBodyBytes: 0,
      async handler(_request, context) {
        const object = await context.storage.bucket("announcement-assets").get(context.params.key);
        return new Response(object.body, {
          headers: { "content-type": object.contentType ?? "application/octet-stream" },
        });
      },
    });
  },
});
```

**You name a logical bucket. You never name a service.** There is no endpoint, region, credential, or
physical bucket anywhere in this contract, and no accessor that could return one. That is what lets
the same module run under Ekklesia and under a future standalone host backed by its own SeaweedFS, a
shared one, MinIO, or AWS S3 — without your code changing.

Never add `storageEndpoint`, `storageAccessKey`, or similar to your module configuration. Those are
the host's, and a module that configures its own object store is a module welded to one deployment.

### Declaring a bucket is a real requirement

If you declare a bucket and the installation has no storage provider configured, your module is
**blocked** — reported as `storage_unavailable` naming that bucket, with its required dependents
blocked behind it. Your `start` hook never runs, so it never has to defend against missing storage.

Declare a bucket only if you need one. A module that declares none is completely unaffected by
whether the installation has object storage, which is why the template declares none.

### The operations

```ts
bucket.list({ prefix, limit, cursor });   // → { objects, cursor? }
bucket.head(key);                          // → metadata only
bucket.get(key);                           // → metadata + body: ReadableStream
bucket.put(key, body, { contentType, contentLength });
bucket.delete(key);
bucket.createReadUrl(key, { expiresIn, downloadFilename }); // → { url, expiresAt }
```

`get` gives you a Web stream, so hand it straight to a `Response` rather than buffering. `put` takes
a `Uint8Array`, string, `Blob`, or a `ReadableStream` — a stream **must** come with `contentLength`,
because every S3-compatible provider needs the length up front and inferring it would mean buffering
the object you were trying to stream.

A listing is paginated. When `cursor` is present, more objects remain; when it is absent, the listing
is complete. Ignoring it will silently truncate a large bucket.

There is deliberately **no** way to create or delete a bucket. Which buckets exist follows from your
manifest and an operator's installation, and nothing your module does can destroy one.

### Delivering objects to a browser

Streaming an object through your own route works, but it puts your module in the path of every byte.
For assets a browser is going to fetch anyway — slide images, video, a PDF — ask for a delivery URL
instead and let the browser fetch it directly
([ADR 0031](../architecture/decisions/0031-direct-object-delivery.md)):

```ts
const assets = context.storage.bucket("announcement-assets");
const slides = await assets.list({ prefix: "slides/" });

return Response.json(
  await Promise.all(
    slides.objects.map(async (object) => ({
      key: object.key,
      ...(await assets.createReadUrl(object.key)),
    })),
  ),
);
```

Signing is local, so building forty URLs costs no round trips and needs no batch call.

**Treat the URL as opaque.** Do not parse it, rewrite it, or read the storage host or bucket out of
it — all of that is the host's business and may change with the deployment. Everything you
legitimately need is `expiresAt`.

`expiresAt` is a `Date`, like `lastModified` on object metadata. Returning it through
`Response.json(...)` serializes it to an ISO 8601 string, which is what a browser should receive —
don't invent your own epoch or locale-formatted representation on the way out, and don't assume a
client can hand the string straight back as a `Date` without parsing it.

**Treat the URL as a bearer token.** Anyone holding it can read that one object until it expires.
Deciding *who may have one* is your route's authorization decision, made before you ask for it;
storage only guarantees the URL reaches no further than the single object it names. Never log a
complete delivery URL, and never return one to someone your route would not have served the bytes to.

**Persist the key, never the URL.** A key is stable and still resolves tomorrow. A URL is a
credential with an expiry date in it, and storing one in your tables will break.

`expiresIn` is in seconds and bounded — a minute at the shortest, six hours at the longest, fifteen
minutes if you say nothing. Out-of-range values are refused rather than quietly adjusted. A
long-running display should re-request state periodically rather than hold a URL forever; if an image
is already loaded when its URL expires, nothing breaks, and the next state refresh carries a fresh
one.

Pass `downloadFilename` only when you want the browser to *save* the file rather than display it —
a bulletin PDF, say. Images and video should stay inline, which is the default.

The URL is not checked against the object first. A URL for a key that does not exist, or one deleted
after signing, simply returns `404` when fetched.

There are no signed **write** URLs. Uploads come through your own route, where you can check size,
type, and who is asking.

### Object keys

Keys may nest (`slides/2026/welcome.png`), and each `/`-separated part must be an ordinary name. A
storage server can resolve `.` and `..` in a request path, which would let a key reach outside your
bucket, so the host refuses them. These keys are all rejected as `STORAGE_KEY_INVALID`, by `get`,
`head`, `put`, `delete`, and `createReadUrl` alike:

- a `.` or `..` part, including `%2e` spellings (`../x`, `a/./b`, `%2e%2e/x`);
- an empty part (a leading `/`, `a//b`, or a trailing `/`);
- a backslash, or a percent-encoded `/` or `\` (`%2f`, `%5c`);
- an empty key, one over 1024 UTF-8 bytes, control characters, and lone surrogates.

A refused key is never rewritten into a different one. Dots inside a name (`.hidden`, `v1.2.png`)
are fine. If you build a key from anything a user sent, such as a filename, refuse what
`isValidModuleStorageKey` refuses before you use it. Better still, key objects by an id you generate
(`assets/<uuid>/original.png`) and keep the user's filename as data.

### Storage failures are yours to handle, and never change your lifecycle

```ts
try {
  const listing = await context.storage.bucket("announcement-assets").list();
} catch (error) {
  // STORAGE_PROVIDER_UNAVAILABLE, STORAGE_OBJECT_NOT_FOUND, STORAGE_OPERATION_DENIED, ...
}
```

`ModuleStorageError` carries a code and nothing else — no endpoint, credential, bucket name, or
provider body — so it is safe to log or return.

**A storage outage is not a lifecycle event.** If the object store is briefly unreachable, your module
stays `running`; retry on your own schedule and report health in your own UI. The platform will never
disable or block a running module because a storage call timed out.

### Serving objects to a browser

Module UI gets no storage access and no credentials. Its authorized module route may either stream
through scoped storage or call `createReadUrl(key)` and return that short-lived bearer URL so the
browser fetches bytes directly from object storage. Primary and display UI consume that URL the same
way: keep it opaque, never persist or log it, and refresh it before expiry. A display host adds no
storage authority and realtime transport does not extend a URL's lifetime.

### Whether your module runs at all is your host's decision

Between discovery and startup, the platform consults its own **enablement configuration** and
resolves which discovered modules are eligible to run
([ADR 0028](../architecture/decisions/0028-module-operational-lifecycle.md)):

```text
present on disk → discovered → enabled → eligible → running
```

Three things matter to you as a module author, and only three.

**You never see it.** Nothing in your manifest declares enablement, nothing in your `register`,
`start`, or `stop` context exposes it, and your module is never told it is enabled. Your host either
loads and starts you, or it does not. **Do not write feature code that asks whether it is enabled in
Ekklesia** — that is what keeps the same implementation runnable under a future standalone host,
whose loading decisions are its own.

**Disabled means nothing of yours runs.** A disabled module's compiled server entrypoint is never
imported, so no hook fires, no route is mounted, no capability is registered, and its UI artifact is
not published or listed. There is no per-request "is this enabled?" check to code against, because
nothing is mounted.

**A module with no stored decision is enabled.** Deploying your module is sufficient to run it; no
initialization step, database edit, or migration is needed to make it appear.

Your **required** dependencies are real: if a module (or the provider of a capability) you declare
under `dependencies.modules.required` / `dependencies.capabilities.required` is disabled, you are
blocked and will not start, with a structured reason naming it. Your **optional** dependencies are
not: if an optional provider is disabled, you start normally and
`context.capabilities.resolve(...)` returns `undefined` — exactly as it does when that provider was
never installed. Declare optional if you can degrade; declare required if you genuinely cannot run.

Your migrations are discovered and applied regardless of enablement — deployed schema ownership is a
deployment fact, not runtime state — so enabling your module later never needs a schema change in the
middle of a restart.

Finally, "running" means your `start` hook completed. It does **not** mean every external resource
you use is reachable. If your object storage or an upstream service is down after you started, that
is your module's own health to surface through your own API and UI; the platform has no health-probe
contract and will keep reporting you as running.

### Discovery and startup, step by step

Core completes discovery before importing any server entrypoint. It then loads and verifies every
eligible module's runtime definition before running hooks, registers all of them dependency-first
into an unpublished staged capability registry and an unpublished staged HTTP route list side by
side, and starts them in the same order. Neither the capability registry nor the route list is published — visible on
`StartedModuleRuntime` — unless every module registers and starts successfully. Shutdown is
reverse-order. If a later module fails to start, Core stops already-started modules in reverse order
and reports any cleanup failures without leaking caught exceptions or machine paths. A failing
`start` hook must clean up its own partial work before rejecting.

## Start from the template

Copy `templates/module` to `modules/<your-module-id>` and follow its README. No central registry edit
is needed: the workspace glob, build, discovery, and runtime loading all find the new package.
