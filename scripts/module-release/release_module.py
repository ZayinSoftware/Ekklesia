"""Which module a release is of, read from the released commit's own manifest and never from an input.

The release tool is the same for every first-party module (ADR 0141). A module's id names its Module
Package and the files beside it; its name is what people read. Both come from `ekklesia.module.json`.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass

# A module id as the manifest contract accepts it (`packages/contracts/src/identifiers.ts`). It becomes
# part of file names and of the path inside the Module Package, so nothing else is ever used as one.
MODULE_ID = re.compile(r"[a-z][a-z0-9]*(?:-[a-z0-9]+)*")


class ModuleError(Exception):
    """The manifest does not say which module this is."""


@dataclass(frozen=True)
class Module:
    id: str
    name: str


def module_of(manifest: str) -> Module:
    """The module a manifest's text describes."""
    try:
        parsed = json.loads(manifest)
    except json.JSONDecodeError:
        parsed = None
    found = parsed if isinstance(parsed, dict) else {}
    identifier, name = found.get("id"), found.get("name")
    if not isinstance(identifier, str) or MODULE_ID.fullmatch(identifier) is None:
        raise ModuleError("ekklesia.module.json states no module id.")
    if not isinstance(name, str) or not name.strip() or not name.isprintable():
        raise ModuleError("ekklesia.module.json states no name.")
    return Module(identifier, name.strip())
