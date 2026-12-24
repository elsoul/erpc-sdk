"""The error of a quote says what is wrong, or what to pass instead."""

from __future__ import annotations

from collections.abc import Mapping

import pytest

from erpc_sdk import (
    SWAP_QUOTE_ERROR_MESSAGES,
    DexChainIds,
    ErpcClient,
    ErpcClientConfig,
    SwapQuoteError,
    SwapQuoteErrorCode,
    TokenChainIds,
    pools,
    tokens,
)

_REQUEST = {
    "chainId": DexChainIds.ETHEREUM_MAINNET,
    "poolDefinitionId": pools.ethereum.UNISWAP_V2_USDC_WETH,
    "inputTokenDeploymentId": tokens.ethereum.WETH,
    "outputTokenDeploymentId": tokens.ethereum.USDC,
    "amountIn": "1",
}


async def _failure(request: Mapping[str, object]) -> SwapQuoteError:
    async with ErpcClient(ErpcClientConfig("unused")) as client:
        with pytest.raises(SwapQuoteError) as caught:
            await client.swap.quote_exact_input(request)
    return caught.value


@pytest.mark.parametrize(
    ("chain", "pool", "coin", "other"),
    [
        (
            DexChainIds.ETHEREUM_MAINNET,
            pools.ethereum.UNISWAP_V2_USDC_WETH,
            tokens.ethereum.ETH,
            tokens.ethereum.USDC,
        ),
        (
            DexChainIds.AVALANCHE_C_MAINNET,
            pools.avalanche_c.LFJ_LEGACY_WAVAX_USDC,
            tokens.avalanche_c.AVAX,
            tokens.avalanche_c.USDC,
        ),
    ],
    ids=["ETH", "AVAX"],
)
async def test_a_quote_for_the_coin_of_a_chain_names_the_token_to_pass(
    chain: str, pool: str, coin: str, other: str
) -> None:
    for given, wanted in ((coin, other), (other, coin)):
        error = await _failure(
            {
                "chainId": chain,
                "poolDefinitionId": pool,
                "inputTokenDeploymentId": given,
                "outputTokenDeploymentId": wanted,
                "amountIn": "1",
            }
        )
        assert error.code == SwapQuoteErrorCode.UNSUPPORTED_TOKEN_STANDARD
        assert str(error) == (
            "Swap token standard is unsupported; pass WETH for ETH, and WAVAX for AVAX"
        )


@pytest.mark.parametrize("chain", [TokenChainIds.BASE_MAINNET, "ethereum"])
async def test_a_chain_without_quotes_is_named_before_any_other_field(chain: str) -> None:
    # The catalog has no pool on such a chain, so a caller has no pool ID to pass.
    error = await _failure({"chainId": chain})
    assert error.code == SwapQuoteErrorCode.UNSUPPORTED_CHAIN
    assert str(error) == "Swap chain is unsupported; quotes work on Ethereum and Avalanche C-Chain"


@pytest.mark.parametrize(
    ("change", "field"),
    [
        ({"chainId": 1}, "chainId"),
        ({"chainId": " eip155:1"}, "chainId"),
        ({"poolDefinitionId": None}, "poolDefinitionId"),
        ({"inputTokenDeploymentId": "the token"}, "inputTokenDeploymentId"),
        ({"outputTokenDeploymentId": ""}, "outputTokenDeploymentId"),
        ({"amountIn": 1}, "amountIn"),
        ({"amountIn": "0"}, "amountIn"),
        ({"freshness": None}, "freshness"),
        ({"freshness": {"maxAge": 1}}, "freshness.maxAge"),
        ({"freshness": {"https://node.example/a-key": 1}}, "freshness"),
        ({"freshness": {"maxBlockAgeSeconds": "1"}}, "freshness.maxBlockAgeSeconds"),
        ({"freshness": {"maxBlockLag": 1025}}, "freshness.maxBlockLag"),
        ({"chainId": "eip155:8453", "amount_in": "1"}, "amount_in"),
        ({"https://node.example/a-key": "1"}, None),  # Not a name, so the text does not repeat it.
        ({1: "1"}, None),
    ],
    ids=str,
)
async def test_an_invalid_request_names_the_field_that_is_wrong(
    change: dict[str, object], field: str | None
) -> None:
    error = await _failure(_REQUEST | change)
    assert error.code == SwapQuoteErrorCode.INVALID_ARGUMENT
    assert str(error) == "Swap request is invalid" + (f": {field}" if field else "")


def test_every_other_quote_error_has_the_text_of_the_public_table() -> None:
    advised = {
        SwapQuoteErrorCode.UNSUPPORTED_CHAIN,
        SwapQuoteErrorCode.UNSUPPORTED_TOKEN_STANDARD,
    }
    for code, text in SWAP_QUOTE_ERROR_MESSAGES.items():
        assert (str(SwapQuoteError(code)) == text) == (code not in advised)
