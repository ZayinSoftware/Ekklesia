#!/usr/bin/env python3
"""Validates one module's release bundle: the Module Package pair, and every file a release holds.

A release holds the Module Package and its checksum. One whose package redistributes covered native code
also holds its corresponding source, that archive's checksum, the redistribution metadata and the source
notice (ADR 0055): all four, or none. Which it needs is not decided here but by Ekklesia's redistribution
gate (`ekklesia-corresponding-source verify`), which the workflow runs on the package twice: before
`seal`, and in `verify` on what the draft served.

Read-only and offline. `release.py` uses these checks before it seals a release, and is the only thing
that publishes one. By hand, or as a workflow step, in a checkout of the module:

    python3 release_assets.py (verify-package|verify) DIRECTORY TAG REVISION
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sys
import tarfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from release_module import Module, ModuleError, module_of  # noqa: E402

MODULE_MANIFEST = "ekklesia.module.json"
PACKAGE_METADATA = "ekklesia.package.json"


# What a Module Package runs on, as the package contract accepts it (`modulePackageTargetSchema`,
# packages/contracts/src/module-package.ts): `any` with no native code, or a platform and an
# architecture, with the C library on Linux.
ANY_TARGET = "any"
TARGET = rf"{ANY_TARGET}|linux-[a-z][a-z0-9]*-(?:glibc|musl)|(?!any-|linux-)[a-z][a-z0-9]*-[a-z][a-z0-9]*"


def archive_pattern(module: Module) -> re.Pattern[str]:
    """`<id>-<version>-<target>.tar.gz`, as `ekklesia-pack-module` names a Module Package."""
    return re.compile(rf"{re.escape(module.id)}-(\d+\.\d+\.\d+)-({TARGET})\.tar\.gz")


class Refused(Exception):
    """The release does not meet a condition that must fail closed."""


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def package_metadata(archive: Path, module: Module) -> dict:
    name = f"{module.id}/{PACKAGE_METADATA}"
    try:
        with tarfile.open(archive, "r:gz") as bundle:
            member = next(
                entry for entry in bundle.getmembers()
                if entry.name == name and entry.isfile()
            )
            extracted = bundle.extractfile(member)
            if extracted is None:
                raise KeyError(member.name)
            return json.loads(extracted.read())
    except (KeyError, StopIteration, tarfile.TarError, json.JSONDecodeError) as error:
        raise Refused(f"cannot read {name} from {archive.name}") from error


def package_pair(directory: Path, tag: str, revision: str, module: Module) -> list[Path]:
    pattern = archive_pattern(module)
    archives = [path for path in directory.iterdir() if path.is_file() and pattern.fullmatch(path.name)]
    if len(archives) != 1:
        raise Refused(f"expected one {module.id} Module Package, found {len(archives)}")

    package = archives[0]
    match = pattern.fullmatch(package.name)
    assert match is not None
    version, target = match.groups()
    if tag != f"v{version}":
        raise Refused(f"tag {tag} does not match package version {version}")
    if not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise Refused("release revision is not a full Git object ID")

    checksum = directory / f"{package.name}.sha256"
    expected = [package, checksum]
    missing = [path.name for path in expected if not path.is_file()]
    if missing:
        raise Refused(f"Module Package pair is incomplete; missing={missing}")
    package_digest = sha256(package)
    checksum_line = checksum.read_text(encoding="utf-8")
    wanted_line = f"{package_digest}  {package.name}\n"
    if checksum_line != wanted_line:
        raise Refused(f"{checksum.name} does not match {package.name}")
    built_digest = os.environ.get("EXPECTED_PACKAGE_SHA256")
    if built_digest is not None and built_digest != package_digest:
        raise Refused("selected Module Package differs from the package job's bytes")
    metadata = package_metadata(package, module)
    if metadata.get("module") != {"id": module.id, "version": version}:
        raise Refused(f"package metadata does not identify {module.id} {version}")
    if metadata.get("target") != target:
        raise Refused(f"package metadata does not name the target {target}")
    if metadata.get("provenance", {}).get("revision") != revision:
        raise Refused("package provenance revision does not match the tag commit")

    return expected


def expected_paths(directory: Path, tag: str, revision: str, module: Module) -> list[Path]:
    """Every file of the release: the package and its checksum first, then its source files, if any."""
    package, checksum = package_pair(directory, tag, revision, module)
    package_digest = sha256(package)
    archive = package.name.removesuffix(".tar.gz")
    source = directory / f"{archive}-corresponding-source.tar.gz"
    source_checksum = directory / f"{source.name}.sha256"
    redistribution = directory / f"{archive}.redistribution.json"
    notice = directory / f"{archive}.source-notice.txt"
    sources = [source, source_checksum, redistribution, notice]
    # A package with no native code redistributes none, so it never has them.
    sourced = not archive.endswith(f"-{ANY_TARGET}") and any(path.is_file() for path in sources)
    expected = [package, checksum, *(sources if sourced else [])]

    missing = [path.name for path in expected if not path.is_file()]
    extras = sorted(path.name for path in directory.iterdir() if path.is_file() and path not in expected)
    if missing or extras:
        raise Refused(f"release bundle differs from the files a release holds; missing={missing}, extra={extras}")
    if not sourced:
        return expected

    source_line = source_checksum.read_text(encoding="utf-8")
    wanted_source_line = f"{sha256(source)}  {source.name}\n"
    if source_line != wanted_source_line:
        raise Refused(f"{source_checksum.name} does not match {source.name}")

    binding = json.loads(redistribution.read_text(encoding="utf-8"))
    package_binding = binding.get("package", {})
    if package_binding.get("file") != package.name or package_binding.get("sha256") != package_digest:
        raise Refused("redistribution metadata does not bind the selected Module Package")
    corresponding = binding.get("correspondingSource", {})
    if corresponding.get("file") != source.name or corresponding.get("sha256") != sha256(source):
        raise Refused("redistribution metadata does not bind the selected corresponding source")

    return expected


def main(argv: list[str]) -> int:
    try:
        if len(argv) != 4 or argv[0] not in {"verify-package", "verify"}:
            raise Refused("usage: release_assets.py (verify-package|verify) DIRECTORY TAG REVISION")
        command, directory, tag, revision = argv
        module = module_of(Path(MODULE_MANIFEST).read_text(encoding="utf-8"))
        selected = (package_pair(Path(directory), tag, revision, module)
                    if command == "verify-package"
                    else expected_paths(Path(directory), tag, revision, module))
        for path in selected:
            print(path)
        return 0
    except (OSError, json.JSONDecodeError, ModuleError, Refused) as error:
        print(f"release_assets: REFUSED: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
