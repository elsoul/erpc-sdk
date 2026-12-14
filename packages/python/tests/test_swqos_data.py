"""The generated SWQoS tables refuse writes, and `Swqos.connect` keeps dialing the data."""

from __future__ import annotations

from typing import Any

import pytest

from erpc_sdk import _swqos_data as data
from erpc_sdk.swqos import (
    ConnectErrorKind,
    Swqos,
    SwqosConnectError,
    SwqosIdentity,
    SwqosRegion,
)


async def test_the_public_tables_refuse_writes_and_connect_keeps_dialing_the_data_address(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    dialed: list[tuple[str, int]] = []

    async def record(self: Swqos, target: Any) -> Any:
        # Stands in for the QUIC open: records where `connect` would dial.
        dialed.append((target.host, target.port))
        raise SwqosConnectError(ConnectErrorKind.UNREACHABLE, region=target.region, detail="probe")

    monkeypatch.setattr(Swqos, "_connect_one", record)
    region = SwqosRegion.LONDON
    expected_code = data.REGION_CODES[region]
    expected_address = data.DEFAULT_QUIC_ADDRESSES[region]

    for table in (data.DEFAULT_QUIC_ADDRESSES, data.REGION_CODES):
        with pytest.raises(TypeError):
            table[region] = "203.0.113.9:1234"  # type: ignore[index]
    assert data.REGION_CODES[region] == expected_code
    assert data.DEFAULT_QUIC_ADDRESSES[region] == expected_address

    with pytest.raises(SwqosConnectError):
        await Swqos.connect(identity=SwqosIdentity.from_seed(bytes(32)), regions=[region])
    host, _, port = expected_address.rpartition(":")
    assert dialed == [(host, int(port))]
