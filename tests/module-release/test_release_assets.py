#!/usr/bin/env python3
"""The module release tool's bundle checks (`scripts/module-release/release_assets.py`) and the module's
identity (`release_module.py`). Publishing is `release.py`'s, tested in `test_release.py`."""

from __future__ import annotations

import hashlib
import io
import json
import os
import sys
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest import mock

TOOL = Path(__file__).resolve().parents[2] / "scripts/module-release"
sys.path.insert(0, str(TOOL))
import release_assets  # noqa: E402
from release_module import Module, ModuleError, module_of  # noqa: E402

MODULE = Module("song-library", "Song Library")
VERSION = "1.2.3"
REVISION = "a" * 40
TAG = f"v{VERSION}"


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def package_pair(directory: Path, module: Module = MODULE, target: str = "linux-x64-glibc",
                 stated: str | None = None) -> list[Path]:
    """A Module Package for `target` and its checksum; its metadata states `stated`, or the same."""
    package = directory / f"{module.id}-{VERSION}-{target}.tar.gz"
    metadata = json.dumps({
        "module": {"id": module.id, "version": VERSION},
        "target": stated or target,
        "provenance": {"revision": REVISION},
    }).encode()
    with tarfile.open(package, "w:gz") as archive:
        member = tarfile.TarInfo(f"{module.id}/ekklesia.package.json")
        member.size = len(metadata)
        archive.addfile(member, io.BytesIO(metadata))

    checksum = directory / f"{package.name}.sha256"
    checksum.write_text(f"{release_assets.sha256(package)}  {package.name}\n", encoding="utf-8")
    return [package, checksum]


def release_bundle(directory: Path, module: Module = MODULE) -> list[Path]:
    package, checksum = package_pair(directory, module)
    source = directory / f"{module.id}-{VERSION}-linux-x64-glibc-corresponding-source.tar.gz"
    source.write_bytes(b"corresponding source")
    source_checksum = directory / f"{source.name}.sha256"
    source_checksum.write_text(f"{release_assets.sha256(source)}  {source.name}\n", encoding="utf-8")
    redistribution = directory / f"{module.id}-{VERSION}-linux-x64-glibc.redistribution.json"
    redistribution.write_text(json.dumps({
        "package": {"file": package.name, "sha256": release_assets.sha256(package)},
        "correspondingSource": {"file": source.name, "sha256": release_assets.sha256(source)},
    }), encoding="utf-8")
    notice = directory / f"{module.id}-{VERSION}-linux-x64-glibc.source-notice.txt"
    notice.write_text("source notice\n", encoding="utf-8")
    return [package, checksum, source, source_checksum, redistribution, notice]


class ReleaseAssetsTest(unittest.TestCase):
    def test_selects_only_the_complete_bound_bundle(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            expected = release_bundle(directory)
            self.assertEqual(release_assets.expected_paths(directory, TAG, REVISION, MODULE), expected)

            (directory / "unexpected.txt").write_text("no", encoding="utf-8")
            with self.assertRaisesRegex(release_assets.Refused, "extra=.'unexpected.txt'"):
                release_assets.expected_paths(directory, TAG, REVISION, MODULE)

    def test_a_package_without_native_code_is_released_alone(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            pair = package_pair(directory, target="any")
            self.assertEqual(release_assets.expected_paths(directory, TAG, REVISION, MODULE), pair)
            # It redistributes nothing, so a source file beside it is not this release's.
            (directory / f"{MODULE.id}-{VERSION}-any.source-notice.txt").write_text("no", encoding="utf-8")
            with self.assertRaisesRegex(release_assets.Refused, "extra=.'song-library-1.2.3-any.source-notice.txt'"):
                release_assets.expected_paths(directory, TAG, REVISION, MODULE)

    def test_source_files_come_all_together_or_not_at_all(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            package, checksum, *sources = release_bundle(directory)
            for path in sources:
                with self.subTest(missing=path.name):
                    data = path.read_bytes()
                    path.unlink()
                    with self.assertRaisesRegex(release_assets.Refused, f"missing=.'{path.name}'"):
                        release_assets.expected_paths(directory, TAG, REVISION, MODULE)
                    path.write_bytes(data)
            for path in sources:
                path.unlink()
            # Native code that needs no source, as the redistribution gate decides.
            self.assertEqual(release_assets.expected_paths(directory, TAG, REVISION, MODULE), [package, checksum])

    def test_takes_only_a_target_the_package_contract_accepts_and_the_package_states(self) -> None:
        for target, accepted in (("any", True), ("linux-x64-glibc", True), ("linux-arm64-musl", True),
                                 ("darwin-arm64", True), ("linux-x64", False), ("any-x64", False),
                                 ("darwin-arm64-glibc", False), ("LINUX-x64-glibc", False), ("", False)):
            with self.subTest(target=target), tempfile.TemporaryDirectory() as temporary:
                directory = Path(temporary)
                pair = package_pair(directory, target=target)
                if accepted:
                    self.assertEqual(release_assets.package_pair(directory, TAG, REVISION, MODULE), pair)
                else:
                    with self.assertRaisesRegex(release_assets.Refused, "found 0"):
                        release_assets.package_pair(directory, TAG, REVISION, MODULE)
        with tempfile.TemporaryDirectory() as temporary:
            package_pair(Path(temporary), target="any", stated="linux-x64-glibc")
            with self.assertRaisesRegex(release_assets.Refused, "does not name the target any"):
                release_assets.package_pair(Path(temporary), TAG, REVISION, MODULE)

    def test_refuses_wrong_tag_revision_and_checksum(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            paths = release_bundle(directory)
            with self.assertRaisesRegex(release_assets.Refused, "tag"):
                release_assets.expected_paths(directory, "v9.9.9", REVISION, MODULE)
            with self.assertRaisesRegex(release_assets.Refused, "provenance"):
                release_assets.expected_paths(directory, TAG, "b" * 40, MODULE)
            with mock.patch.dict(os.environ, {"EXPECTED_PACKAGE_SHA256": "0" * 64}):
                with self.assertRaisesRegex(release_assets.Refused, "package job's bytes"):
                    release_assets.expected_paths(directory, TAG, REVISION, MODULE)
            paths[1].write_text(f"{'0' * 64}  {paths[0].name}\n", encoding="utf-8")
            with self.assertRaisesRegex(release_assets.Refused, "does not match"):
                release_assets.expected_paths(directory, TAG, REVISION, MODULE)

    def test_never_takes_another_modules_package(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            release_bundle(directory)
            # Neither a longer nor a shorter id is this module's, whatever its file is named after.
            for other in ("library", "song", "song-library-extra"):
                with self.subTest(other=other), self.assertRaisesRegex(release_assets.Refused, f"one {other} Module Package"):
                    release_assets.package_pair(directory, TAG, REVISION, Module(other, "Other"))

        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            built = release_bundle(directory)
            renamed = directory / built[0].name.replace(MODULE.id, "hymns")
            built[0].rename(renamed)
            (directory / f"{renamed.name}.sha256").write_text(
                f"{release_assets.sha256(renamed)}  {renamed.name}\n", encoding="utf-8")
            with self.assertRaisesRegex(release_assets.Refused, "cannot read hymns/ekklesia.package.json"):
                release_assets.package_pair(directory, TAG, REVISION, Module("hymns", "Hymns"))


class ModuleTest(unittest.TestCase):
    def test_the_manifest_says_which_module_it_is(self) -> None:
        self.assertEqual(module_of('{"id": "song-library", "name": " Song Library "}'), MODULE)

    def test_an_id_that_is_not_one_is_never_used_as_a_path(self) -> None:
        for identifier in ("../signage", "Signage", "a/b", "a b", "", "-a", "a-", "a.b", "a\n", 7, None):
            with self.subTest(identifier=identifier), self.assertRaises(ModuleError):
                module_of(json.dumps({"id": identifier, "name": "A module"}))
        for name in ("", "  ", "two\nlines", "a\x1b[2Kb", 7, None):
            with self.subTest(name=name), self.assertRaises(ModuleError):
                module_of(json.dumps({"id": "songs", "name": name}))
        for text in ("", "[]", "not json"):
            with self.subTest(text=text), self.assertRaises(ModuleError):
                module_of(text)


if __name__ == "__main__":
    unittest.main()
