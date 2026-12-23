"""Print what a program meets on the objects of the Python package: the clients and the errors.

They are built without a connection, and nothing reaches the network.
"""

from __future__ import annotations

import enum
import inspect
from collections.abc import Iterator, Mapping
from typing import Any

from python_source import PACKAGE, SCALARS, inside, show, type_name


def error_lines(path: str, cls: type) -> Iterator[str]:
    """What an error class sets itself, such as its code. A user compares it."""
    wanted = [p for p in inspect.signature(cls).parameters.values() if p.default is p.empty]
    try:
        error = cls(*(1 for p in wanted if p.kind is p.POSITIONAL_OR_KEYWORD))
    except Exception:
        return  # The user passes the code to this class, and 1 is not a code.
    for name, value in vars(error).items():
        if isinstance(value, str) and not name.startswith("_"):
            yield f"{path}(...).{name} = {show(value)}"


def answered(value: Any) -> set[str]:
    """The names an object answers through ``__getattr__``, found by asking for each candidate."""
    if not hasattr(type(value), "__getattr__"):
        return set()
    seen: set[int] = set()

    def strings(item: Any) -> Iterator[str]:
        if isinstance(item, str):
            yield item
        elif id(item) not in seen:
            seen.add(id(item))
            children: list[Any] = []
            if isinstance(item, Mapping):
                children = [*item, *item.values()]
            elif isinstance(item, (list, tuple, set, frozenset)):
                children = [*item]
            elif inside(type(item).__module__):
                children = [getattr(item, name) for name in getattr(item, "__dict__", {})]
            for child in children:
                yield from strings(child)

    return {name for name in strings(value) if name.isidentifier() and hasattr(value, name)}


def instance_lines(path: str, value: Any) -> Iterator[str]:
    for name in sorted(answered(value) | set(dir(value))):
        if name.startswith("_"):
            continue
        child = getattr(value, name)
        if callable(child):
            yield f"{path}.{name}: method"
            continue
        text = f" = {show(child)}" if isinstance(child, SCALARS) else ""
        yield f"{path}.{name}: {type_name(type(child))}{text}"
        if inside(type(child).__module__) and not isinstance(child, enum.Enum):
            yield from instance_lines(f"{path}.{name}", child)


def client_lines(package: Any) -> Iterator[str]:
    settings = {
        "create_erpc_client": ("ErpcClientConfig", {"api_key": "dummy-key"}),
        "create_erpc_cloud_client": ("ErpcCloudClientConfig", {"access_token": "dummy-token"}),
        "create_mayan_swift_v2_bridge_client": ("MayanSwiftV2BridgeConfig", {}),
    }
    for factory, (config, options) in settings.items():
        # A factory that is gone is already missing from the names.
        if hasattr(package, factory) and hasattr(package, config):
            client = getattr(package, factory)(getattr(package, config)(**options))
            yield from instance_lines(f"{PACKAGE}.{factory}()", client)
