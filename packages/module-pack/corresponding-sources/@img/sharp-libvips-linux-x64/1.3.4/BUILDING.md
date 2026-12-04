# Rebuilding `@img/sharp-libvips-linux-x64` 1.3.4

This directory is the corresponding source for one redistributed native binary. These instructions
say how to rebuild it from the source here, and how to use a rebuilt or modified library in place of
the redistributed one. They are technical instructions. They are not a legal opinion, and they have
not been legally certified.

## What this corresponds to

| | |
| --- | --- |
| Package | `@img/sharp-libvips-linux-x64` 1.3.4, from the npm registry |
| Declared licence | `LGPL-3.0-or-later` |
| Content digest | `ekklesia-content-v1:sha256:2927fe11493461fa34847191d0b9b1c6441007c3e99f306e5708cb07fb0a5e59` |
| Binary | `lib/libvips-cpp.so.8.18.7` (SONAME `libvips-cpp.so.8.18.7`) |
| Target | Linux, x86-64, glibc 2.28 or newer |
| Used by | `sharp` 0.35.5, through `@img/sharp-linux-x64` 0.35.5 |

`lib/libvips-cpp.so.8.18.7` is one shared object. libvips and the libraries it uses are built as
static libraries and linked into it: 27 C and C++ libraries, glib's bundled gvdb, librsvg with its
Rust crates, and the Rust standard library. `recipe.json` lists every component, its licence, its
source file and patches with their SHA-256, and its relationship to the binary. `PROVENANCE.md`
records how all of this was established, and `licenses/` holds the reviewed licence and notice
material.

## What is here

- `sources/sharp-libvips-1.3.4.tar.gz`: the build definitions that produced the binary. They are
  `build.sh`, `build/posix.sh`, `platforms/linux-x64/` (a Dockerfile and its toolchain files), and
  `versions.properties`.
- `sources/*.tar.*`: the source archive of every compiled library, exactly as `build/posix.sh`
  downloads it.
- `patches/`: the five patches `build/posix.sh` applies: glib, mozjpeg, librsvg, libultrahdr, and
  libvips.
- `sources/crates/`: all 353 Rust crates librsvg's resolved `Cargo.lock` records.
  - 147 are compiled into the binary.
  - 17 are needed only to build it: build-script dependencies, and one procedural macro that adds no
    code.
  - 189 serve librsvg's other workspace members, its tests, or other platforms. Cargo resolves the
    whole workspace lockfile even when it builds one package, so it needs them present to build
    offline. None of them is compiled into the binary.

  `recipe.json` records each crate's role.
- `sources/rust/rust-src-nightly-2026-09-27.tar.xz`: the standard-library source of the Rust toolchain
  that built librsvg, `rustc 1.101.0-nightly (75a75c3e0 2026-09-26)`.
- `build/`: the resolved librsvg `Cargo.lock`, and the two scripts below that point the unchanged build
  logic at these files.

Every file's SHA-256 is in `recipe.json` and in the archive's top-level `corresponding-source.json`.
Check them before building.

## How the original was built

sharp-libvips builds the binary in a Rocky Linux 8 container, which pins glibc 2.28:

```sh
./build.sh linux-x64
#   = docker build --pull -t vips-dev-linux-x64 platforms/linux-x64
#     docker run --rm -v "$PWD:/packaging" vips-dev-linux-x64 sh -c /packaging/build/posix.sh
```

`platforms/linux-x64/Dockerfile` installs the toolchain: gcc-toolset-15, cmake, nasm, pkgconf, meson
and ninja (from pip), a nightly Rust toolchain through rustup, and cargo-c. `build/posix.sh` then
downloads each library's archive, applies the patches, builds every library as a static library into
`/target`, and links libvips-cpp. It packs the result as `sharp-libvips-linux-x64.tar.gz`, whose
`lib/libvips-cpp.so.8.18.7` is the file the npm package ships. Meson runs with
`wrap_mode = 'nofallback'` (`platforms/linux-x64/meson.ini`), so it downloads no subproject. The only
forced fallback, gvdb, builds from the copy inside glib's archive.

## Rebuilding from this source

You need a Linux x86-64 host with Docker. Building the container image needs network access to fetch
the toolchain (Rocky Linux packages, rustup, pip, and crates.io for cargo-c). Source for the library
itself comes only from this directory.

1. **Unpack the build definitions.**

   ```sh
   tar -xzf sources/sharp-libvips-1.3.4.tar.gz      # creates sharp-libvips-1.3.4/
   ```

2. **Point the build at this source.**

   ```sh
   sh build/prepare-offline.sh sharp-libvips-1.3.4
   ```

   It copies the archives and patches into `sharp-libvips-1.3.4/offline/`. It unpacks the crates into
   a vendored directory source; Cargo checks each against the lockfile's checksum. It then makes three
   mechanical edits:
   - in `build/posix.sh`, `CURL` becomes `offline/offline-curl.sh`. That script answers each URL the
     script would download with its local copy, using `build/url-map.tsv`, and fails for any other URL;
   - in `build/posix.sh`, `cargo update --workspace` becomes a copy of the resolved `Cargo.lock`. Cargo
     is set offline and uses the vendored crates;
   - in `platforms/linux-x64/Dockerfile`, the Rust toolchain is pinned to `nightly-2026-09-27`, the
     toolchain whose `rustc` built the original. The upstream file installs whatever nightly is
     current.

   Nothing that is compiled changes: every patch is still applied by `build/posix.sh`, exactly as
   upstream.

3. **Build.**

   ```sh
   cd sharp-libvips-1.3.4
   ./build.sh linux-x64
   ```

   The result is `sharp-libvips-1.3.4/sharp-libvips-linux-x64.tar.gz`. Its
   `lib/libvips-cpp.so.8.18.7` is the rebuilt library. A full build takes from tens of minutes to an
   hour, depending on the host.

**Modifying a component.** Before step 3, change the source the build uses. Then `build/posix.sh`
compiles your version in place of the original:
- for a C or C++ library, replace its archive in `offline/files/` under the same name, or add a patch
  to the matching step of `build/posix.sh`;
- for a Rust crate, edit it under `offline/vendor/`. The `.cargo-checksum.json` files list no
  per-file checksums, so an edited crate still builds.

The result is not byte-identical to the redistributed binary: a compiler toolchain, timestamps, and
paths that were not recorded can all differ. It is built from the same source, by the same
definitions, for the same target.

## Using a rebuilt or modified library

sharp's native addon, `@img/sharp-linux-x64/lib/sharp-linux-x64-0.35.5.node`, links
`libvips-cpp.so.8.18.7` dynamically. Its RPATH begins with `$ORIGIN/../../sharp-libvips-linux-x64/lib`.
In an installed or extracted Ekklesia Module Package, that resolves to:

```text
<module directory>/node_modules/@img/sharp-libvips-linux-x64/lib/libvips-cpp.so.8.18.7
```

To use your library, replace that file with your build's `lib/libvips-cpp.so.8.18.7`. Keep the file
name and SONAME, and keep libvips's C++ API compatible with libvips 8.18, which sharp 0.35.5 is
compiled against. Then restart the process that loads the module. No other file changes, and the
addon does not need rebuilding.

`ldd <module directory>/node_modules/@img/sharp-linux-x64/lib/sharp-linux-x64-0.35.5.node` shows which
`libvips-cpp.so.8.18.7` the addon resolves.

A module package's own `ekklesia.package.json` records the SHA-256 of each file it shipped, so a
modified tree is no longer the package Ekklesia verified at installation. Install it as your own
build.
