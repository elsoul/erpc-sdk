"""`import erpc_sdk` is light, and still has every name it promises."""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import typing
from pathlib import Path
from typing import Any

import pytest

import erpc_sdk
from erpc_sdk import _exports

# What is loaded after each step, in a new process.
_STEPS = """
import json, sys

def loaded():
    parts = [name for name in sys.modules if name.partition(".")[0] == "erpc_sdk"]
    libraries = [name for name in ("Crypto", "httpx", "websockets") if name in sys.modules]
    return {"parts": len(parts), "libraries": libraries}

seen = []
import erpc_sdk
seen.append(loaded())
from erpc_sdk import list_token_deployments
seen.append(loaded())
from erpc_sdk import ErpcClient, ErpcClientConfig
ErpcClient(ErpcClientConfig("key"))
seen.append(loaded())
erpc_sdk.MayanSwiftV2LocalBuild
seen.append(loaded())
print(json.dumps(seen))
"""


# Load each module as the first one, and list the parts that are asked for before their package.
_ORDER = """
import json, sys
import erpc_sdk
from erpc_sdk import _exports

early = []

def watch(event, arguments):
    if event == "import" and arguments[0].startswith("erpc_sdk."):
        if arguments[0].rpartition(".")[0] not in sys.modules:
            early.append(arguments[0])

sys.addaudithook(watch)
for home in sorted({*_exports.HOMES.values(), "swqos"}):
    for name in [name for name in sys.modules if name.startswith("erpc_sdk.")]:
        del sys.modules[name]
    __import__(f"erpc_sdk.{home}")
print(json.dumps(early))
"""


def _run(script: str, folder: Path) -> Any:
    done = subprocess.run(
        [sys.executable, "-c", script], capture_output=True, text=True, timeout=60, cwd=folder
    )
    assert done.returncode == 0, done.stderr
    return json.loads(done.stdout)


def test_a_part_is_loaded_when_it_is_first_used(tmp_path: Path) -> None:
    package, catalog, client, bridge = _run(_STEPS, tmp_path)
    assert package == {"parts": 2, "libraries": []}
    assert catalog == {"parts": 4, "libraries": []}
    assert client["libraries"] == ["httpx"]
    assert bridge["libraries"] == ["Crypto", "httpx"]


def test_a_package_is_loaded_before_its_parts(tmp_path: Path) -> None:
    # In the other order, two threads that load them at the same time block each other, and Python
    # ends one of the imports with an error.
    assert _run(_ORDER, tmp_path) == []


def test_a_value_that_a_test_replaces_is_not_kept(monkeypatch: pytest.MonkeyPatch) -> None:
    with monkeypatch.context() as patch:
        patch.setattr("erpc_sdk.config.DEFAULT_TIMEOUT", 1)
        assert erpc_sdk.DEFAULT_TIMEOUT == 1
    assert erpc_sdk.DEFAULT_TIMEOUT == 30


def test_type_checkers_see_the_names_that_a_program_gets(monkeypatch: pytest.MonkeyPatch) -> None:
    found = {name: getattr(erpc_sdk, name) for name in _exports.HOMES}
    assert {*erpc_sdk.__all__} <= {*found} <= {*dir(erpc_sdk)}

    # Run the package's own file once more, the way a type checker reads it.
    monkeypatch.setattr(typing, "TYPE_CHECKING", True)
    spec = importlib.util.spec_from_file_location(
        "erpc_sdk", erpc_sdk.__file__, submodule_search_locations=list(erpc_sdk.__path__)
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    seen = {name: value for name, value in vars(module).items() if not name.startswith("_")}
    del seen["TYPE_CHECKING"]
    assert seen == found


def test_a_tool_that_follows_import_statements_finds_every_part() -> None:
    # Nuitka skips what only type checkers read, and cannot follow a name in a string.
    assert "_api" in _exports._for_bundlers.__code__.co_names


def test_a_name_that_does_not_exist_is_refused_as_usual() -> None:
    with pytest.raises(AttributeError, match="^module 'erpc_sdk' has no attribute 'nothing'$"):
        erpc_sdk.nothing  # noqa: B018
    with pytest.raises(ImportError, match="^cannot import name 'nothing' from 'erpc_sdk'"):
        from erpc_sdk import nothing  # noqa: F401
