"""An error can leave the process that raised it: a pool of worker processes pickles it."""

from __future__ import annotations

import copy
import pickle
from collections.abc import Awaitable
from typing import Any

import httpx
import pytest

from erpc_sdk import (
    BridgeError,
    BridgeErrorCode,
    ErpcAbortedError,
    ErpcBatchPolicyError,
    ErpcClient,
    ErpcClientConfig,
    ErpcConfigError,
    ErpcError,
    ErpcErrorCode,
    ErpcInvalidResponseError,
    ErpcJsonRpcError,
    ErpcNotConfiguredError,
    ErpcTimeoutError,
    ErpcTransportError,
    SwapExecutionError,
    SwapExecutionErrorCode,
    SwapQuoteError,
    SwapQuoteErrorCode,
)
from erpc_sdk.swqos import (
    CheckErrorKind,
    ConfigErrorKind,
    ConfirmErrorKind,
    ConnectErrorKind,
    SendErrorKind,
    SwqosCheckError,
    SwqosConfigError,
    SwqosConfirmError,
    SwqosConnectError,
    SwqosSendError,
)

ERRORS = [
    ErpcError(ErpcErrorCode.HTTP, "text"),
    ErpcConfigError("text"),
    ErpcNotConfiguredError("solana.rpc"),
    ErpcTransportError("text", reason="dns"),
    ErpcTimeoutError(1.5),
    ErpcAbortedError(),
    ErpcInvalidResponseError("text"),
    ErpcBatchPolicyError("text"),
    ErpcJsonRpcError(-32000, "text", {"accounts": [1, None]}),
    BridgeError(BridgeErrorCode.PROVIDER_HTTP, 503),
    BridgeError(BridgeErrorCode.LOCAL_BUILD_INVALID, reason="price-unavailable"),
    SwapQuoteError(SwapQuoteErrorCode.STATE_STALE),
    SwapExecutionError(SwapExecutionErrorCode.SIMULATION_REVERTED),
    SwqosConfigError(ConfigErrorKind.NO_REGIONS),
    SwqosConnectError(ConnectErrorKind.REJECTED, region="fra", code=2, reason="busy\n"),
    SwqosSendError(SendErrorKind.TIMEOUT, region="fra", after=1),
    SwqosCheckError(CheckErrorKind.TOO_LARGE, size=2, limit=1),
    SwqosConfirmError(ConfirmErrorKind.UNEXPECTED_RESPONSE, method="getSlot"),
]


def _content(error: BaseException) -> object:
    return type(error), str(error), error.args, vars(error)


@pytest.mark.parametrize("error", ERRORS, ids=lambda error: type(error).__name__)
def test_an_error_is_the_same_after_pickle(error: Exception) -> None:
    assert _content(pickle.loads(pickle.dumps(error))) == _content(error)
    assert _content(copy.copy(error)) == _content(error)


def test_a_bridge_error_that_was_pickled_by_0_19_has_no_reason() -> None:
    error = BridgeError(BridgeErrorCode.PROVIDER_HTTP, 503)
    del error.__dict__["reason"]  # This field came with 0.20.
    assert pickle.loads(pickle.dumps(error)).reason is None


async def test_the_refusal_of_a_key_is_the_same_after_pickle() -> None:
    refusal = httpx.Response(401, json={"error": "Unauthorized"}, headers={"retry-after": "3"})
    async with httpx.AsyncClient(transport=httpx.MockTransport(lambda _: refusal)) as http:
        call: Awaitable[Any] = (
            ErpcClient(ErpcClientConfig("key"), http_client=http).solana.rpc.get_slot().send()
        )
        with pytest.raises(ErpcError) as caught:
            await call
    error = pickle.loads(pickle.dumps(caught.value))
    assert str(error) == "ERPC request failed with HTTP 401: Unauthorized; check the RPC key"
    assert (error.status, error.reason, error.retry_after) == (401, "Unauthorized", 3.0)
