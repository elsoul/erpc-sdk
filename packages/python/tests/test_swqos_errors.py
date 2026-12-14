from __future__ import annotations

import pytest

from erpc_sdk.swqos import (
    CheckErrorKind,
    ConnectErrorKind,
    SendErrorKind,
    SwqosCheckError,
    SwqosConnectError,
    SwqosError,
    SwqosRegion,
    SwqosSendError,
)


def test_a_connect_error_carries_entry_text_escaped_and_cut_to_256_characters() -> None:
    reason = "a\nbé" + "x" * 1000

    error = SwqosConnectError(
        ConnectErrorKind.REJECTED, region=SwqosRegion.LONDON, code=0x128, reason=reason
    )

    assert error.reason == "a\\nb\\u{e9}" + "x" * 246 + "..."
    assert "\n" not in str(error)
    assert isinstance(error, SwqosError)
    assert error.next_step() in str(error)


def test_an_error_refuses_to_be_built_without_the_fields_its_kind_names() -> None:
    with pytest.raises(ValueError):
        SwqosConnectError(ConnectErrorKind.NOT_ALLOWLISTED, region=SwqosRegion.LONDON)
    with pytest.raises(ValueError):
        SwqosCheckError(CheckErrorKind.TOO_LARGE, size=5000)


def test_a_send_error_tells_whether_sending_the_same_bytes_again_is_safe() -> None:
    def lost(handed_off: bool) -> SwqosSendError:
        return SwqosSendError(
            SendErrorKind.CONNECTION_LOST,
            region=SwqosRegion.TOKYO,
            handed_off=handed_off,
            detail="closed",
        )

    stopped = SwqosSendError(SendErrorKind.STREAM_STOPPED, region=SwqosRegion.TOKYO, code=0)

    assert SendErrorKind.STREAM_STOPPED == "stream_stopped"
    assert lost(handed_off=False).next_step() != lost(handed_off=True).next_step()
    assert lost(handed_off=True).next_step() == stopped.next_step()


def test_an_exhausted_connect_budget_says_other_processes_count_against_the_same_limit() -> None:
    error = SwqosConnectError(ConnectErrorKind.CONNECT_BUDGET_EXHAUSTED, retry_after=12.5)

    assert "other processes using the same identity count against the same limit" in (
        error.next_step()
    )
