"""Typed account, usage, and Cloud read clients."""

from __future__ import annotations

import math
import re
from datetime import datetime
from typing import cast
from urllib.parse import quote

from .errors import ErpcConfigError, ErpcInvalidResponseError
from .transport import RestTransport
from .types import (
    DEFAULT_REQUEST_OPTIONS,
    CloudCredit,
    CloudOffering,
    CloudResource,
    CloudResourceStatus,
    MonthlyApiKeyUsage,
    RequestOptions,
    TokenBalance,
)

_YEAR_MONTH = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")
_RESOURCE_KINDS = {"bare-metal", "solana-grpc", "solana-shredstream", "vps"}
_RESOURCE_MODES = {"dedicated", "direct", "shared"}
_BILLING_STATUSES = {"active", "grace-period", "inactive", "suspended"}
_ALERT_LEVELS = {"critical", "normal", "suspended", "warning"}


def _mapping(value: object) -> dict[str, object]:
    if not isinstance(value, dict) or not all(isinstance(key, str) for key in value):
        raise ErpcInvalidResponseError()
    return cast(dict[str, object], value)


def _string(value: object) -> str:
    if not isinstance(value, str):
        raise ErpcInvalidResponseError()
    return value


def _number(value: object, *, integer: bool = False, nonnegative: bool = False) -> int | float:
    if not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(value):
        raise ErpcInvalidResponseError()
    if integer and not isinstance(value, int):
        raise ErpcInvalidResponseError()
    if nonnegative and value < 0:
        raise ErpcInvalidResponseError()
    return value


def _datetime(value: object) -> str:
    text = _string(value)
    try:
        datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError as error:
        raise ErpcInvalidResponseError() from error
    return text


class AccountClient:
    def __init__(self, transport: RestTransport) -> None:
        self._transport = transport

    async def get_token_balance(
        self, options: RequestOptions = DEFAULT_REQUEST_OPTIONS
    ) -> TokenBalance:
        value = await self._transport.get("/v3/erpc/token-balance", options=options)
        data = _mapping(value)
        if data.get("plan") not in {"business", "developer", "free", "pro"}:
            raise ErpcInvalidResponseError("ERPC returned an invalid token balance")
        _number(data.get("max_tokens"), integer=True)
        _number(data.get("remaining_tokens"), integer=True)
        if data.get("next_refill_at") is not None:
            _string(data.get("next_refill_at"))
        return cast(TokenBalance, data)


class UsageClient:
    def __init__(self, transport: RestTransport) -> None:
        self._transport = transport

    async def get_monthly_api_key_usage(
        self,
        year_month: str | None = None,
        options: RequestOptions = DEFAULT_REQUEST_OPTIONS,
    ) -> MonthlyApiKeyUsage:
        """Get the monthly usage of each key.

        ERPC refuses an RPC key here with HTTP 401: use ``ErpcCloudClient`` with an
        account key, which starts with ``erpcat_``.
        """
        if year_month is not None and not _YEAR_MONTH.fullmatch(year_month):
            raise ErpcConfigError("year_month must use YYYY-MM format")
        value = await self._transport.get(
            "/v3/user/api-keys/usage", {"yearMonth": year_month}, options
        )
        envelope = _mapping(value)
        if envelope.get("success") is not True:
            raise ErpcInvalidResponseError(
                "ERPC returned an invalid monthly API key usage response"
            )
        usage = _mapping(envelope.get("message"))
        try:
            year = _string(usage.get("yearMonth"))
            if not _YEAR_MONTH.fullmatch(year):
                raise ErpcInvalidResponseError()
            for field in ("keyCount", "totalCount", "totalCredits"):
                _number(usage.get(field))
            if not isinstance(usage.get("hasStrandedUsage"), bool):
                raise ErpcInvalidResponseError()
            if usage.get("updatedAt") is not None:
                _string(usage.get("updatedAt"))
            self._validate_chains(usage.get("chains"))
            api_keys = usage.get("apiKeys")
            if not isinstance(api_keys, list):
                raise ErpcInvalidResponseError()
            for value in api_keys:
                item = _mapping(value)
                _string(item.get("apiKeyLast4"))
                for field in ("apiKeyLength", "count", "credits"):
                    _number(item.get(field))
                if item.get("keyId") is not None:
                    _number(item.get("keyId"))
                if item.get("updatedAt") is not None:
                    _string(item.get("updatedAt"))
                self._validate_chains(item.get("chains"))
        except ErpcInvalidResponseError as error:
            raise ErpcInvalidResponseError(
                "ERPC returned an invalid monthly API key usage response"
            ) from error
        return cast(MonthlyApiKeyUsage, usage)

    @staticmethod
    def _validate_chains(value: object) -> None:
        if not isinstance(value, list):
            raise ErpcInvalidResponseError()
        for raw_chain in value:
            chain = _mapping(raw_chain)
            _string(chain.get("chain"))
            _number(chain.get("count"))
            _number(chain.get("credits"))
            if chain.get("updatedAt") is not None:
                _string(chain.get("updatedAt"))
            methods = chain.get("methods")
            if not isinstance(methods, list):
                raise ErpcInvalidResponseError()
            for raw_method in methods:
                method = _mapping(raw_method)
                _string(method.get("method"))
                for field in ("count", "creditCost", "credits"):
                    _number(method.get(field))
                if method.get("updatedAt") is not None:
                    _string(method.get("updatedAt"))


class CloudCatalogClient:
    def __init__(self, transport: RestTransport) -> None:
        self._transport = transport

    async def list(self, options: RequestOptions = DEFAULT_REQUEST_OPTIONS) -> list[CloudOffering]:
        value = await self._transport.get("/v4/cloud/catalog", options=options)
        try:
            envelope = _mapping(value)
            message = _mapping(envelope.get("message"))
            offerings = message.get("offerings")
            if envelope.get("success") is not True or not isinstance(offerings, list):
                raise ErpcInvalidResponseError()
            for raw in offerings:
                item = _mapping(raw)
                for field in ("id", "name", "description"):
                    _string(item.get(field))
                if item.get("kind") not in _RESOURCE_KINDS:
                    raise ErpcInvalidResponseError()
                if item.get("mode") is not None and item.get("mode") not in _RESOURCE_MODES:
                    raise ErpcInvalidResponseError()
                for field in ("regions", "capabilities"):
                    array = item.get(field)
                    if not isinstance(array, list) or not all(
                        isinstance(entry, str) for entry in array
                    ):
                        raise ErpcInvalidResponseError()
        except ErpcInvalidResponseError as error:
            raise ErpcInvalidResponseError("ERPC returned an invalid Cloud catalog") from error
        return cast(list[CloudOffering], offerings)


class CloudCreditClient:
    def __init__(self, transport: RestTransport) -> None:
        self._transport = transport

    async def get(self, options: RequestOptions = DEFAULT_REQUEST_OPTIONS) -> CloudCredit:
        value = await self._transport.get("/v4/cloud/credit", options=options)
        try:
            envelope = _mapping(value)
            if envelope.get("success") is not True:
                raise ErpcInvalidResponseError()
            credit = _mapping(envelope.get("message"))
            if credit.get("alertLevel") not in _ALERT_LEVELS:
                raise ErpcInvalidResponseError()
            _number(credit.get("balanceCents"), integer=True)
            _number(credit.get("burnRateCentsPerHour"), integer=True, nonnegative=True)
            if credit.get("timeToZeroHours") is not None:
                _number(credit.get("timeToZeroHours"), nonnegative=True)
            _datetime(credit.get("quoteTimestamp"))
            _datetime(credit.get("quoteExpiresAt"))
        except ErpcInvalidResponseError as error:
            raise ErpcInvalidResponseError(
                "ERPC returned an invalid Cloud credit snapshot"
            ) from error
        return cast(CloudCredit, credit)


class CloudResourcesClient:
    def __init__(self, transport: RestTransport) -> None:
        self._transport = transport

    async def list(self, options: RequestOptions = DEFAULT_REQUEST_OPTIONS) -> list[CloudResource]:
        value = await self._transport.get("/v4/cloud/resources", options=options)
        try:
            envelope = _mapping(value)
            message = _mapping(envelope.get("message"))
            resources = message.get("resources")
            if envelope.get("success") is not True or not isinstance(resources, list):
                raise ErpcInvalidResponseError()
            for resource in resources:
                self._validate_resource(resource)
        except ErpcInvalidResponseError as error:
            raise ErpcInvalidResponseError(
                "ERPC returned an invalid Cloud resource list"
            ) from error
        return cast(list[CloudResource], resources)

    async def get(
        self, resource_id: str, options: RequestOptions = DEFAULT_REQUEST_OPTIONS
    ) -> CloudResource:
        resource_id = self._resource_id(resource_id)
        value = await self._transport.get(
            f"/v4/cloud/resources/{quote(resource_id, safe='')}", options=options
        )
        try:
            envelope = _mapping(value)
            message = _mapping(envelope.get("message"))
            if envelope.get("success") is not True:
                raise ErpcInvalidResponseError()
            resource = self._validate_resource(message.get("resource"))
        except ErpcInvalidResponseError as error:
            raise ErpcInvalidResponseError("ERPC returned an invalid Cloud resource") from error
        return cast(CloudResource, resource)

    async def get_status(
        self, resource_id: str, options: RequestOptions = DEFAULT_REQUEST_OPTIONS
    ) -> CloudResourceStatus:
        resource_id = self._resource_id(resource_id)
        value = await self._transport.get(
            f"/v4/cloud/resources/{quote(resource_id, safe='')}/status",
            options=options,
        )
        try:
            envelope = _mapping(value)
            if envelope.get("success") is not True:
                raise ErpcInvalidResponseError()
            status = _mapping(envelope.get("message"))
            _string(status.get("id"))
            _string(status.get("status"))
            if "billing" in status:
                billing = _mapping(status["billing"])
                if billing.get("status") not in _BILLING_STATUSES:
                    raise ErpcInvalidResponseError()
                if "hourlyCredits" in billing:
                    _number(billing["hourlyCredits"], nonnegative=True)
                for field in ("nextChargeAt", "graceEndsAt"):
                    if field in billing:
                        _datetime(billing[field])
        except ErpcInvalidResponseError as error:
            raise ErpcInvalidResponseError(
                "ERPC returned an invalid Cloud resource status"
            ) from error
        return cast(CloudResourceStatus, status)

    @staticmethod
    def _resource_id(value: str) -> str:
        result = value.strip()
        if not result:
            raise ErpcConfigError("resource_id must not be empty")
        return result

    @staticmethod
    def _validate_resource(value: object) -> dict[str, object]:
        resource = _mapping(value)
        _string(resource.get("id"))
        _string(resource.get("status"))
        if resource.get("kind") not in _RESOURCE_KINDS:
            raise ErpcInvalidResponseError()
        if resource.get("mode") is not None and resource.get("mode") not in _RESOURCE_MODES:
            raise ErpcInvalidResponseError()
        for field in ("name", "region", "createdAt"):
            if resource.get(field) is not None:
                _string(resource[field])
        return resource
