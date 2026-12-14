"""The per-identity connection budget, counted across every region in this process."""

from __future__ import annotations

import threading
import time
from collections import deque
from collections.abc import Callable

from .._swqos_data import CONNECTIONS_PER_MINUTE_PER_IDENTITY, SwqosProvider
from ._errors import ConnectErrorKind, SwqosConnectError

DEFAULT_PROVIDER = SwqosProvider.ERPC_SWQOS
"""The provider a connection goes to when none is chosen."""

_WINDOW_SECONDS = 60.0


class ConnectionBudget:
    """Counts connection attempts per provider and identity over a sliding window.

    `clock` returns seconds on a monotonic scale; tests inject their own.
    """

    def __init__(
        self,
        limit: int = CONNECTIONS_PER_MINUTE_PER_IDENTITY,
        window: float = _WINDOW_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if limit < 1 or window <= 0:
            raise ValueError("limit must be at least 1 and window must be positive")
        self._limit = limit
        self._window = window
        self._clock = clock
        self._lock = threading.Lock()
        self._ledger: dict[tuple[SwqosProvider, bytes], deque[float]] = {}

    def take(self, identity: bytes, provider: SwqosProvider = DEFAULT_PROVIDER) -> None:
        """Counts one connection attempt for `identity` (its 32-byte public key).

        Raises `SwqosConnectError` (`connect_budget_exhausted`) with the seconds until the
        oldest counted attempt leaves the window when the limit is already used.
        """
        now = self._clock()
        with self._lock:
            attempts = self._ledger.setdefault((provider, bytes(identity)), deque())
            while attempts and now - attempts[0] >= self._window:
                attempts.popleft()
            if len(attempts) >= self._limit:
                retry_after = max(0.0, self._window - (now - attempts[0]))
                raise SwqosConnectError(
                    ConnectErrorKind.CONNECT_BUDGET_EXHAUSTED, retry_after=retry_after
                )
            attempts.append(now)


# The budget every client in this process shares.
PROCESS_BUDGET = ConnectionBudget()
