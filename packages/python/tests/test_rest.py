from __future__ import annotations

import httpx
import pytest

from erpc_sdk import (
    ErpcClient,
    ErpcClientConfig,
    ErpcCloudClient,
    ErpcCloudClientConfig,
    ErpcConfigError,
    ErpcInvalidResponseError,
)


@pytest.mark.asyncio
async def test_usage_validates_year_month_before_transport() -> None:
    http = httpx.AsyncClient(transport=httpx.MockTransport(lambda _: httpx.Response(500)))
    erpc = ErpcClient(ErpcClientConfig("secret"), http_client=http)
    with pytest.raises(ErpcConfigError, match="YYYY-MM"):
        await erpc.usage.get_monthly_api_key_usage("2026-13")
    await erpc.close()
    await http.aclose()


@pytest.mark.asyncio
async def test_usage_unwraps_and_validates_envelope() -> None:
    usage = {
        "apiKeys": [],
        "chains": [],
        "hasStrandedUsage": False,
        "keyCount": 0,
        "totalCount": 0,
        "totalCredits": 0,
        "updatedAt": None,
        "yearMonth": "2026-08",
    }

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.params["yearMonth"] == "2026-08"
        return httpx.Response(200, json={"success": True, "message": usage})

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    erpc = ErpcClient(ErpcClientConfig("secret"), http_client=http)
    assert await erpc.usage.get_monthly_api_key_usage("2026-08") == usage
    await erpc.close()
    await http.aclose()


def test_cloud_rejects_non_local_plain_http_and_redacts_token() -> None:
    with pytest.raises(ErpcConfigError, match="HTTPS"):
        ErpcCloudClientConfig("token", endpoint="http://example.test")
    config = ErpcCloudClientConfig(" top-secret ", endpoint="http://localhost:9000/")
    assert "top-secret" not in repr(config)
    assert config.endpoint == "http://localhost:9000/"
    config = ErpcCloudClientConfig(
        "token", endpoint="https://user:url-secret@gw.example/url-secret"
    )
    assert "endpoint='https://gw.example/'" in repr(config)


@pytest.mark.asyncio
async def test_cloud_catalog_and_resource_paths_are_scoped_reads() -> None:
    paths: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        paths.append(request.url.path)
        assert request.headers["authorization"] == "Bearer access"
        if request.url.path.endswith("/catalog"):
            return httpx.Response(
                200,
                json={
                    "success": True,
                    "message": {
                        "offerings": [
                            {
                                "id": "vps-small",
                                "kind": "vps",
                                "name": "Small",
                                "description": "Small compute",
                                "regions": ["eu"],
                                "capabilities": ["compute"],
                            }
                        ]
                    },
                },
            )
        return httpx.Response(
            200,
            json={
                "success": True,
                "message": {"resource": {"id": "a/b", "kind": "vps", "status": "ready"}},
            },
        )

    http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    cloud = ErpcCloudClient(
        ErpcCloudClientConfig("access", endpoint="https://example.test/base"),
        http_client=http,
    )
    assert (await cloud.catalog.list())[0]["id"] == "vps-small"
    assert (await cloud.resources.get("a/b"))["status"] == "ready"
    assert paths == ["/base/v4/cloud/catalog", "/base/v4/cloud/resources/a/b"]
    await cloud.close()
    await http.aclose()


@pytest.mark.asyncio
async def test_invalid_account_response_is_rejected() -> None:
    http = httpx.AsyncClient(
        transport=httpx.MockTransport(lambda _: httpx.Response(200, json={"plan": "unknown"}))
    )
    erpc = ErpcClient(ErpcClientConfig("secret"), http_client=http)
    with pytest.raises(ErpcInvalidResponseError):
        await erpc.account.get_token_balance()
    await erpc.close()
    await http.aclose()
