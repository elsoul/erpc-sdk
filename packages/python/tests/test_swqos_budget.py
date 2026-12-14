from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

from erpc_sdk.swqos import (
    DEFAULT_PROVIDER,
    ConnectErrorKind,
    SwqosConnectError,
    SwqosProvider,
)
from erpc_sdk.swqos._budget import ConnectionBudget

_ROOT = Path(__file__).resolve().parents[3]


class _Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def test_the_budget_refuses_the_ninth_connection_in_a_minute_and_gives_one_back_with_time() -> None:
    clock = _Clock()
    budget = ConnectionBudget(clock=clock)
    identity = os.urandom(32)
    for _ in range(8):
        budget.take(identity)
        clock.now += 1.0

    # The first attempt was 8 seconds ago, so it leaves the window in 52 seconds.
    with pytest.raises(SwqosConnectError) as refused:
        budget.take(identity)
    assert refused.value.kind is ConnectErrorKind.CONNECT_BUDGET_EXHAUSTED
    assert refused.value.retry_after == pytest.approx(52.0)

    clock.now += 52.0
    budget.take(identity)
    with pytest.raises(SwqosConnectError) as refused_again:
        budget.take(identity)
    assert refused_again.value.retry_after == pytest.approx(1.0)


def test_a_refused_attempt_is_not_counted_and_each_identity_has_its_own_budget() -> None:
    clock = _Clock()
    budget = ConnectionBudget(limit=2, clock=clock)
    first, second = os.urandom(32), os.urandom(32)
    budget.take(first)
    clock.now += 30.0
    budget.take(first)
    clock.now += 10.0

    for _ in range(3):
        with pytest.raises(SwqosConnectError):
            budget.take(first)
    budget.take(second)
    clock.now += 20.0

    # The attempt from 60 seconds ago left the window; the refusals took no place in it.
    budget.take(first)
    with pytest.raises(SwqosConnectError):
        budget.take(first)


def test_the_default_provider_is_erpc_swqos_and_is_the_provider_a_budget_counts_under() -> None:
    data = json.loads((_ROOT / "registry" / "swqos.json").read_text())
    identity = os.urandom(32)
    budget = ConnectionBudget(limit=2, clock=_Clock())

    assert DEFAULT_PROVIDER is SwqosProvider.ERPC_SWQOS
    assert DEFAULT_PROVIDER.value == "erpc_swqos" == data["provider"]
    budget.take(identity)
    budget.take(identity, SwqosProvider.ERPC_SWQOS)
    with pytest.raises(SwqosConnectError):
        budget.take(identity)
