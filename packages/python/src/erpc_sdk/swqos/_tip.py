"""Pick a tip recipient."""

from __future__ import annotations

import secrets

from .. import _swqos_data


def tip_recipient() -> str:
    """Pick one tip recipient for a transaction.

    Each call draws from `TIP_RECIPIENTS` independently, so consecutive calls spread across the
    accounts. The draw uses the operating system's randomness, so `random.seed()` in your program
    does not fix it, and forked workers do not repeat each other's picks. To choose one yourself,
    index `TIP_RECIPIENTS` directly.

    >>> from erpc_sdk.swqos import TIP_RECIPIENTS, tip_recipient
    >>> tip_recipient() in TIP_RECIPIENTS
    True
    """
    return secrets.choice(_swqos_data.TIP_RECIPIENTS)
