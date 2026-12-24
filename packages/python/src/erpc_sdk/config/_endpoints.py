"""One endpoint: its URL, its headers, and what an error must not repeat of them."""

from __future__ import annotations

import base64
from collections.abc import Mapping
from contextlib import suppress
from dataclasses import dataclass, field
from urllib.parse import SplitResult, quote, unquote, unquote_plus, urlencode, urlsplit, urlunsplit

from ..errors import UNBOUNDED_VARIANT_LENGTH, ErpcConfigError


def _split_url(value: str) -> SplitResult | None:
    """Split a URL, or return None: the parser's error quotes a part of the value."""
    with suppress(ValueError):
        parsed = urlsplit(value)
        _ = parsed.port
        return parsed
    return None


def _direct_url(value: object, *, websocket: bool) -> str:
    """Validate a direct endpoint while preserving its exact request target."""
    if not isinstance(value, str):
        raise ErpcConfigError("direct endpoint must be an absolute URL")
    value = value.strip()
    # Require the explicit authority delimiter so parsers cannot disagree on
    # opaque or schemeless URL forms.
    separator = value.find("://")
    if separator <= 0 or value[:separator].lower() not in (
        ("ws", "wss") if websocket else ("http", "https")
    ):
        raise ErpcConfigError("direct endpoint must be an absolute URL")
    # Fragments are never part of an HTTP request target.  Check the literal
    # delimiter before parsing so an empty fragment is rejected as well.
    if "#" in value:
        raise ErpcConfigError("direct endpoint must not contain a fragment")
    parsed = _split_url(value)
    if parsed is None or not parsed.scheme or not parsed.netloc or not parsed.hostname:
        raise ErpcConfigError("direct endpoint must be an absolute URL")
    # urlsplit exposes userinfo through username/password, but checking the
    # authority itself also catches an empty `@` prefix.
    if "@" in parsed.netloc or parsed.username is not None or parsed.password is not None:
        raise ErpcConfigError("direct endpoint must not contain userinfo")
    return value


def _without_userinfo(url: str) -> str:
    """Drop the user name and the password: only the request needs them."""
    parsed = urlsplit(url)
    return urlunsplit(parsed._replace(netloc=parsed.netloc.rpartition("@")[2]))


def _origin_url(value: str) -> str:
    """Return only the origin: a path can hold a credential as well as a query."""
    parsed = urlsplit(_without_userinfo(value))
    return urlunsplit((parsed.scheme, parsed.netloc, "/", "", ""))


def direct_endpoint_redactions(endpoint: RpcEndpointConfig) -> tuple[str, ...]:
    """Collect direct path, query and scoped-header values for SDK error redaction."""
    values: list[str] = []
    for url in (endpoint.http_url, endpoint.websocket_url):
        if url is None:
            continue
        parsed = urlsplit(url)
        for component in parsed.path.split("/"):
            if component:
                values.extend((component, unquote(component)))
        # Keep both raw query components (for already encoded values) and
        # decoded values (for native JSON-RPC error data).
        for component in parsed.query.split("&"):
            raw_value = component.split("=", 1)[1] if "=" in component else component
            if raw_value:
                values.extend((raw_value, unquote_plus(raw_value)))
    values.extend(header_redactions(endpoint.headers))
    # Preserve order for deterministic diagnostics while removing duplicates.
    return tuple(dict.fromkeys(values))


def hosted_redactions(
    api_key: str | None, headers: Mapping[str, str], endpoint: str
) -> tuple[str, ...]:
    """Collect the API key, the global header values and the parts of the URL for the same use.

    The shorter path segments are the routes that the SDK adds, such as "bitcoin".
    """
    keys = (api_key,) if api_key else ()
    path = (
        value
        for component in urlsplit(endpoint).path.split("/")
        for value in (component, unquote(component))
        if len(value) >= UNBOUNDED_VARIANT_LENGTH
    )
    return tuple(
        dict.fromkeys((*keys, *header_redactions(headers), *_userinfo_redactions(endpoint), *path))
    )


def _userinfo_redactions(endpoint: str) -> list[str]:
    """Collect the user name and the password of a URL, and the header value that holds both.

    The HTTP client decodes the percent escapes, and the WebSocket client sends them as written.
    """
    written = urlsplit(endpoint).netloc.rpartition("@")[0].partition(":")[::2]
    values: list[str] = []
    for name, password in (written, tuple(map(unquote, written))):
        sent = base64.b64encode(f"{name}:{password}".encode()).decode()
        values += [name, password, sent]
    return values if any(written) else []


def header_redactions(headers: Mapping[str, str]) -> list[str]:
    """Collect header values, and the credentials inside an authorization header."""
    values: list[str] = []
    for name, value in headers.items():
        # What is not text is refused where the headers are sent.
        if value and isinstance(name, str) and isinstance(value, str):
            # The spaces around a value are not sent.
            values.append(value.strip())
            scheme, _, credential = " ".join(value.split(None, 1)).partition(" ")
            if credential and (
                name.lower() in {"authorization", "proxy-authorization"}
                or scheme.lower() in {"bearer", "basic"}
            ):
                credential = credential.strip()
                values.append(credential)
                if scheme.lower() == "basic":
                    try:
                        decoded = base64.b64decode(credential, validate=True).decode()
                    except (ValueError, UnicodeDecodeError):
                        pass
                    else:
                        values.append(decoded)
                        if ":" in decoded:
                            username, password = decoded.split(":", 1)
                            values.extend((username, password))
    return values


def normalize_endpoint(value: str, *, local_http_only: bool = False) -> str:
    parsed = _split_url(value)
    if parsed is None or not parsed.scheme or not parsed.netloc:
        raise ErpcConfigError("endpoint must be an absolute HTTP(S) URL")
    local = parsed.hostname in {"127.0.0.1", "::1", "localhost"}
    allowed = parsed.scheme == "https" or (
        parsed.scheme == "http" and (not local_http_only or local)
    )
    if not allowed:
        message = (
            "endpoint must use HTTPS except on localhost"
            if local_http_only
            else "endpoint must use HTTP or HTTPS"
        )
        raise ErpcConfigError(message)
    path = parsed.path.rstrip("/") or "/"
    return urlunsplit((parsed.scheme, parsed.netloc, path, "", ""))


def _http_url(value: object, name: str) -> tuple[str, SplitResult]:
    """Return a plain HTTP(S) URL and its parts, or refuse it without retaining userinfo."""
    message = f"{name} must be an absolute HTTP(S) URL"
    if not isinstance(value, str):
        raise ErpcConfigError(message)
    candidate = value.strip()
    parsed = _split_url(candidate)
    if (
        parsed is None
        or "#" in candidate
        or parsed.scheme.lower() not in {"http", "https"}
        or not parsed.netloc
        or not parsed.hostname
        or "@" in parsed.netloc
        or parsed.username is not None
        or parsed.password is not None
    ):
        raise ErpcConfigError(message)
    return candidate, parsed


def _normalize_new_hosted_endpoint(value: object, field_name: str) -> str:
    """Normalize a sealed-client hosted root."""
    _, parsed = _http_url(value, field_name)
    path = parsed.path.rstrip("/") or "/"
    return urlunsplit((parsed.scheme, parsed.netloc, path, "", ""))


def endpoint_with_path(endpoint: str, path: str) -> str:
    parsed = urlsplit(endpoint)
    base = parsed.path.rstrip("/")
    joined = f"{base}/{path.lstrip('/')}"
    return urlunsplit((parsed.scheme, parsed.netloc, joined, "", ""))


def websocket_url(endpoint: str, api_key: str, path: str = "") -> str:
    parsed = urlsplit(endpoint_with_path(endpoint, path))
    scheme = "wss" if parsed.scheme == "https" else "ws"
    query = urlencode({"api-key": api_key}, quote_via=quote)
    return urlunsplit((scheme, parsed.netloc, parsed.path, query, ""))


def _checked_headers(headers: object, owner: str) -> dict[str, str]:
    """Copy the headers of one endpoint, which must be ones that HTTP can carry."""
    if not isinstance(headers, Mapping):
        raise ErpcConfigError(f"{owner} headers must be a mapping")
    if not all(
        isinstance(name, str)
        and name
        and name.isascii()
        and all(character.isalnum() or character in "!#$%&'*+-.^_`|~" for character in name)
        and isinstance(value, str)
        and value.isascii()
        and all(
            ord(character) >= 0x20 and ord(character) != 0x7F or character == "\t"
            for character in value
        )
        for name, value in headers.items()
    ):
        raise ErpcConfigError(f"{owner} headers must contain valid HTTP values")
    return dict(headers)


@dataclass(frozen=True, repr=False, slots=True)
class RpcEndpointConfig:
    """A caller-owned direct JSON-RPC HTTP/WebSocket endpoint."""

    http_url: str
    websocket_url: str | None = None
    headers: Mapping[str, str] = field(default_factory=dict)

    def __post_init__(self) -> None:
        object.__setattr__(self, "http_url", _direct_url(self.http_url, websocket=False))
        if self.websocket_url is not None:
            object.__setattr__(
                self,
                "websocket_url",
                _direct_url(self.websocket_url, websocket=True),
            )
        object.__setattr__(self, "headers", _checked_headers(self.headers, "direct endpoint"))

    def __repr__(self) -> str:
        websocket = None if self.websocket_url is None else _origin_url(self.websocket_url)
        return (
            f"RpcEndpointConfig(http_url={_origin_url(self.http_url)!r}, "
            f"websocket_url={websocket!r}, header_names={list(self.headers)!r})"
        )


@dataclass(frozen=True, repr=False, slots=True)
class SuiGrpcWebEndpointConfig:
    """Caller-owned Sui gRPC-Web base prefix and scoped headers."""

    base_url: str
    headers: Mapping[str, str] = field(default_factory=dict)

    def __post_init__(self) -> None:
        # The target is checked, but not rewritten.
        base_url, _ = _http_url(self.base_url, "Sui gRPC-Web endpoint")
        object.__setattr__(self, "base_url", base_url)
        object.__setattr__(self, "headers", _checked_headers(self.headers, "Sui gRPC-Web endpoint"))

    def __repr__(self) -> str:
        public = _origin_url(self.base_url)
        return f"SuiGrpcWebEndpointConfig(base_url={public!r}, header_names={list(self.headers)!r})"
