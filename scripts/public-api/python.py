"""Print the public API surface of the Python package, one item per line.

Signatures, annotations and aliases come from the source text (python_source.py).
Which names exist, what a class inherits and what a value is come from the
imported package.
"""

from __future__ import annotations

import ast
import dataclasses
import enum
import importlib
import inspect
import os
import pkgutil
import re
import sys
import typing
from collections.abc import Collection, Iterator, Mapping
from functools import cache
from pathlib import Path
from typing import Any

from python_source import (
    FUNCTIONS,
    PACKAGE,
    SCALARS,
    Definition,
    canonical,
    fields_text,
    find,
    inside,
    is_alias,
    load,
    lookup,
    public_objects,
    render,
    runtime,
    shorten,
    show,
    signature,
    type_name,
    typed_dict_keys,
    unnamed_shapes,
    value_type,
)

SOURCE = Path(__file__).resolve().parents[2] / "packages" / "python" / "src"
# Values that change with the data or the release, not with the API.
UNRECORDED = re.compile(r"__version__|\w*_(AS_OF|AS_OF_DATE|CONTENT_DIGEST)")
LONGEST_VALUE = 500
PRESENCE_ONLY = {"__eq__", "__hash__", "__repr__", "__str__"}
CONSTRUCTION = {"__init__", "__post_init__"}


def function_lines(
    path: str, function: Any, *, kind: str = "", bound: bool = False, scope: Any = None
) -> Iterator[str]:
    function = inspect.unwrap(function)
    nodes = load(function.__module__).functions.get(function.__qualname__)
    if not nodes:
        raise LookupError(f"no source text for {path}")
    overloads = [n for n in nodes if "overload" in map(decorator_name, n.decorator_list)]
    for node in overloads or nodes[-1:]:
        word = "async def" if isinstance(node, ast.AsyncFunctionDef) else "def"
        word = "async generator def" if inspect.isasyncgenfunction(function) else word
        word = f"abstract {word}" if getattr(function, "__isabstractmethod__", False) else word
        text = signature(node, function.__module__, bound=bound, scope=scope)
        yield f"{path}: {kind}{word}{text}"


def decorator_name(node: ast.expr) -> str:
    return getattr(node, "attr", getattr(node, "id", ""))


def class_kind(cls: type) -> str:
    flags = []
    if issubclass(cls, enum.Enum):
        return "enum"
    if issubclass(cls, BaseException):
        return "exception"
    if issubclass(cls, tuple) and hasattr(cls, "_fields"):
        return "named tuple"
    if dataclasses.is_dataclass(cls):
        flags = [f for f in ("frozen", "order") if getattr(cls.__dataclass_params__, f)]
    # Without an instance dictionary a user cannot add attributes.
    flags += ["slots"] if cls.__dictoffset__ == 0 else []
    flags += ["abstract"] if inspect.isabstract(cls) else []
    flags += ["final"] if getattr(cls, "__final__", False) else []
    kind = "protocol" if getattr(cls, "_is_protocol", False) else "class"
    kind = "dataclass" if dataclasses.is_dataclass(cls) else kind
    return kind + (f" ({', '.join(flags)})" if flags else "")


def default_of(field: Any) -> str:
    if field.default_factory is not dataclasses.MISSING:
        made = isinstance(field.default_factory, type)
        return f" = {type_name(field.default_factory)}()" if made else " = ..."
    return "" if field.default is dataclasses.MISSING else f" = {show(field.default)}"


def ancestors(cls: type) -> Iterator[str]:
    for base in cls.__mro__[1:]:
        name = type_name(base)
        if base not in (object, typing.Generic, typing.Protocol) and name[0] not in "~_":
            yield name
    # ``ABC.register`` makes a subclass that the inheritance list does not show.
    for definition in canonical:
        other = runtime(definition)
        if type(other).__name__ == "ABCMeta" and other is not cls and issubclass(cls, other):
            yield type_name(other)


def constructor(cls: type, family: list[type]) -> str:
    for owner in family:
        source = load(owner.__module__)
        if nodes := source.functions.get(f"{owner.__qualname__}.__init__"):
            text = signature(nodes[-1], owner.__module__, bound=True, scope=vars(owner))
            return text.removesuffix(" -> None")
        types, shown = declared(family), []
        if "_fields" in vars(owner):
            values = {n: f" = {show(v)}" for n, v in owner._field_defaults.items()}
            shown = [f"{name}: {types[name]}{values.get(name, '')}" for name in owner._fields]
            return f"({', '.join(shown)})"
        if "__dataclass_params__" in vars(owner):
            fields = [f for f in dataclasses.fields(owner) if f.init]
            for field in sorted(fields, key=lambda f: f.kw_only):
                shown += ["*"] if field.kw_only and "*" not in shown else []
                shown.append(f"{field.name}: {types[field.name]}{default_of(field)}")
            return f"({', '.join(shown)})"
    return "(*args: object)" if issubclass(cls, BaseException) else "()"


def declared(family: list[type]) -> dict[str, str]:
    """The annotated names of the class bodies, the most derived class first."""
    found: dict[str, str] = {}
    for owner in family:
        for node in load(owner.__module__).classes[owner.__qualname__].body:
            if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
                found.setdefault(node.target.id, render(node.annotation, owner.__module__))
    return found


def assigned(family: list[type]) -> Iterator[tuple[str, str]]:
    """The attributes that only a statement such as ``self.name = value`` creates."""
    for owner in family:
        for method in load(owner.__module__).classes[owner.__qualname__].body:
            if not isinstance(method, FUNCTIONS) or not method.args.args:
                continue
            for node in ast.walk(method):
                if not isinstance(node, (ast.Assign, ast.AnnAssign)):
                    continue
                for target in node.targets if isinstance(node, ast.Assign) else [node.target]:
                    name = getattr(target, "attr", "")
                    if ast.unparse(target) == f"{method.args.args[0].arg}.{name}":
                        yield name, assigned_type(node, method, owner.__module__)


def assigned_type(node: Any, method: Any, module: str) -> str:
    if isinstance(node, ast.AnnAssign):
        return render(node.annotation, module)
    if isinstance(node.value, ast.Name):
        arguments = [*method.args.args, *method.args.kwonlyargs]
        known = {a.arg: render(a.annotation, module) for a in arguments if a.annotation}
        return known.get(node.value.id, "?")
    if isinstance(node.value, ast.Call):
        made = lookup(node.value.func, module)
        if isinstance(made, Definition):
            source = load(made.module).nodes[made.name]
            returns = getattr(source, "returns", None)
            return render(returns, made.module) if returns else render(node.value.func, module)
    return "?"


def member_lines(path: str, name: str, value: Any, kind: str, scope: Any) -> Iterator[str]:
    if isinstance(value, property):
        getter = inspect.unwrap(value.fget)
        node = load(getter.__module__).functions[getter.__qualname__][0]
        writable = " (writable)" if value.fset else ""
        yield f"{path}.{name}: property -> {render(node.returns, getter.__module__)}{writable}"
    elif isinstance(value, (classmethod, staticmethod)):
        bound = isinstance(value, classmethod)
        word = f"{type(value).__name__} "
        yield from function_lines(
            f"{path}.{name}", value.__func__, kind=word, bound=bound, scope=scope
        )
    elif inspect.isfunction(inspect.unwrap(value)):
        yield from function_lines(f"{path}.{name}", value, bound=True, scope=scope)
    elif isinstance(value, type) and inside(value.__module__):
        yield from class_lines(f"{path}.{name}", value)
    elif inspect.isdatadescriptor(value):
        yield f"{path}.{name}: {kind or 'attribute'}"
    else:
        text = f" = {show(value)}" if isinstance(value, SCALARS) else ""
        yield f"{path}.{name}: {kind or value_type(value)}{text}"


def class_lines(path: str, cls: type) -> Iterator[str]:
    family = [c for c in cls.__mro__ if inside(c.__module__)]
    types_ = declared(family)
    yield f"{path}: {class_kind(cls)}"
    yield from (f"{path}: subclass of {name}" for name in ancestors(cls))
    if parameters := getattr(cls, "__parameters__", ()):
        names = [render(ast.Name(p.__name__), cls.__module__) for p in parameters]
        yield f"{path}: generic over {', '.join(names)}"
    if issubclass(cls, enum.Enum):
        yield from (f"{path}.{n} = {show(m.value)}" for n, m in cls.__members__.items())
    else:
        yield f"{path}{constructor(cls, family)}"
    if cls.__hash__ is None:
        yield f"{path}.__hash__: none"
    options = [vars(c)["__dataclass_params__"] for c in family if "__dataclass_params__" in vars(c)]
    yield from (f"{path}.__eq__: defined by the package" for option in options if option.eq)
    yield from (f"{path}.__repr__: defined by the package" for option in options if option.repr)
    fields = {f.name: f for f in dataclasses.fields(cls)} if options else {}
    seen = set(getattr(cls, "__members__", ()))
    for owner in family:
        for name, value in vars(owner).items():
            own = f"{owner.__qualname__}.{name}" in load(owner.__module__).functions
            special = name.startswith("__") and own and name not in CONSTRUCTION
            if name in seen or name in fields or name.startswith("_") and not special:
                continue
            seen.add(name)
            if name in PRESENCE_ONLY:
                yield f"{path}.{name}: defined by the package"
            else:
                yield from member_lines(path, name, value, types_.get(name, ""), vars(owner))
    for name, text in [*types_.items(), *assigned(family)]:
        if name not in seen and not name.startswith("_"):
            seen.add(name)
            hidden = name in fields and not fields[name].compare
            yield f"{path}.{name}: {text}{' (not compared)' if hidden else ''}"


@cache
def from_catalog(definition: Definition) -> bool:
    source = load(definition.module)
    node = source.nodes[definition.name]
    if source.catalog or not isinstance(node, (ast.Assign, ast.AnnAssign)):
        return source.catalog
    names = (lookup(child, definition.module) for child in ast.walk(node))
    return any(from_catalog(n) for n in names if isinstance(n, Definition) and n != definition)


def value_lines(path: str, definition: Definition) -> Iterator[str]:
    value = runtime(definition)
    annotation = getattr(load(definition.module).nodes[definition.name], "annotation", None)
    kind = render(annotation, definition.module) if annotation else value_type(value)
    kind = f"Final[{value_type(value)}]" if kind == "Final" else kind
    recorded = not from_catalog(definition) and not UNRECORDED.fullmatch(definition.name)
    if recorded and isinstance(value, Mapping):
        yield from (f"{path}[{show(key)}] = {show(item)}" for key, item in value.items())
    flat = isinstance(value, (tuple, list, set, frozenset)) and all(
        isinstance(item, SCALARS) for item in value
    )
    short = isinstance(value, SCALARS) and len(ascii(value)) <= LONGEST_VALUE
    short = short or dataclasses.is_dataclass(value)
    written = fields_text(value) if dataclasses.is_dataclass(value) else show(value)
    yield f"{path}: {kind}" + (f" = {written}" if recorded and (flat or short) else "")


def item_lines(path: str, definition: Definition) -> Iterator[str]:
    value = runtime(definition)
    if typing.is_typeddict(value):
        yield f"{path}: typed dictionary"
        keys = typed_dict_keys(definition)
        yield from (f"{path}[{ascii(key)}]: {text}" for key, text in keys.items())
    elif isinstance(value, typing.TypeVar):
        name = ast.Name(definition.name)
        yield f"{path}: type variable {render(name, definition.module)}"
    elif is_alias(definition):
        node: Any = load(definition.module).nodes[definition.name]
        yield f"{path}: type alias = {render(node.value, definition.module)}"
    elif isinstance(value, type):
        yield from class_lines(path, value)
    elif inspect.isfunction(inspect.unwrap(value)):
        yield from function_lines(path, value)
    else:
        yield from value_lines(path, definition)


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


def unlisted_lines(module: str, listed: Collection[str]) -> Iterator[str]:
    """A name that ``__all__`` leaves out can still be imported, so its loss breaks someone."""
    source = load(module)
    names = {*source.nodes, *source.imports} - {"*", *listed} if listed else ()
    for name in names:
        target = None if name.startswith("_") else find(module, name)
        inner = isinstance(target, Definition) and f"{target.module}.".startswith(f"{module}.")
        if inner or target and name in source.nodes:
            yield f"{module}.{name}: not in __all__"


def surface() -> set[str]:
    package = importlib.import_module(PACKAGE)
    found = [m.name for m in pkgutil.walk_packages(package.__path__, f"{PACKAGE}.")]
    modules = [PACKAGE, *(name for name in found if "._" not in name)]
    lines = {f"{name}: module" for name in modules}
    paths: dict[str, Definition] = {}
    for module in modules:
        listed = getattr(importlib.import_module(module), "__all__", None)
        lines.update(unlisted_lines(module, listed or ()))
        for name in listed or [n for n in load(module).nodes if not n.startswith("_")]:
            target = find(module, name)
            if isinstance(target, Definition):
                paths[f"{module}.{name}"] = target
            elif target:
                lines.add(f"{module}.{name}: {target.path}")
            else:
                raise LookupError(f"{module}.{name} is public but nothing defines it")
    for path, target in sorted(
        paths.items(), key=lambda p: (p[0].count("."), p[0].split(".")[-1] != p[1].name, p[0])
    ):
        canonical.setdefault(target, path)
    for target, path in canonical.items():
        if not isinstance(runtime(target), SCALARS):
            public_objects.setdefault(id(runtime(target)), shorten(path))
    for path, target in paths.items():
        if canonical[target] == path or isinstance(runtime(target), typing.TypeVar):
            lines.update(item_lines(path, target))
        else:
            lines.add(f"{path} -> {canonical[target]}")
    lines.update(client_lines(package))
    described: set[Definition] = set()
    while waiting := unnamed_shapes - described:
        for target in waiting:
            lines.update(item_lines(f"~{target.name}", target))
        described |= waiting
    return lines


def main() -> int:
    sys.path.insert(0, str(SOURCE))
    sys.dont_write_bytecode = True
    # The clients read the proxy settings of the machine when they are created.
    for name in [name for name in os.environ if name.lower().endswith("_proxy")]:
        del os.environ[name]
    try:
        text = "\n".join(sorted(surface())) + "\n"
    except Exception as error:
        message = " ".join(str(error).split())
        print(f"cannot read the Python surface: {type(error).__name__}: {message}", file=sys.stderr)
        return 1
    sys.stdout.buffer.write(text.encode("utf-8"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
