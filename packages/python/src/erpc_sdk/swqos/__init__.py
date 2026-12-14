"""Send signed Solana transactions to SWQoS Premium entries over QUIC.

A client is configured per provider (`SwqosProvider`); the default, and today
the only, provider is `erpc_swqos`, the six ERPC SWQoS Premium entries. The SDK
only carries bytes the caller already signed: it never holds a wallet, and the
QUIC identity (`SwqosIdentity`) is a connection credential that never signs a
transaction.

Importing this package needs no extra: the identity, the certificate layout,
the pre-send check, the landing read (`swqos_confirm`) and the errors are plain Python.
The QUIC client needs `pip install "erpc-sdk[swqos]>0.12.0"`.
"""

from __future__ import annotations

from .. import _swqos_data
from .._swqos_data import SwqosProvider, SwqosRegion
from ._budget import DEFAULT_PROVIDER
from ._cert import certificate_public_key, client_certificate_der
from ._check import CheckedTransaction, TransactionFormat, check_transaction
from ._client import (
    ConnectionInfo,
    SendReceipt,
    Swqos,
    SwqosWarning,
    SwqosWarningKind,
)
from ._confirm import (
    BlockhashExpired,
    ConfirmOptions,
    Failed,
    Landed,
    Landing,
    LandingQuery,
    SwqosCommitment,
    TimedOut,
    swqos_confirm,
)
from ._errors import (
    CheckErrorKind,
    ConfigErrorKind,
    ConfirmErrorKind,
    ConnectErrorKind,
    SendErrorKind,
    SwqosCheckError,
    SwqosConfigError,
    SwqosConfirmError,
    SwqosConnectError,
    SwqosError,
    SwqosSendError,
)
from ._identity import SwqosIdentity
from ._tip import tip_recipient

DATA_AS_OF = _swqos_data.DATA_AS_OF
"""The date the bundled entry data (addresses, limits) was last confirmed, `YYYY-MM-DD`."""

MAX_STREAM_BYTES = _swqos_data.MAX_STREAM_BYTES
"""The largest transaction one entry stream accepts, in bytes."""

MAX_CONCURRENT_STREAMS = _swqos_data.MAX_CONCURRENT_UNI_STREAMS
"""Concurrent streams one entry connection allows."""

CONNECTIONS_PER_MINUTE = _swqos_data.CONNECTIONS_PER_MINUTE_PER_IDENTITY
"""New connections the SDK opens per identity per minute, counted in this process across
every region. The entry operator's limit is per identity, so other processes using the same
identity count against it too; this process does not see them."""

TIP_RECIPIENTS = _swqos_data.TIP_RECIPIENTS
"""The accounts a tip can be paid to, in data order (the provider's list).

A tip is a System Program transfer to one of these accounts. Index the tuple to choose one
yourself, or call `tip_recipient()`."""

MIN_TIP_LAMPORTS = _swqos_data.MIN_TIP_LAMPORTS
"""The smallest tip, in lamports, the provider's documentation lists."""

TIP_DATA_AS_OF = _swqos_data.TIP_DATA_AS_OF
"""The date the tip accounts and the minimum were last read from the provider's documentation,
`YYYY-MM-DD`. It is separate from `DATA_AS_OF`, which dates the entry addresses."""

ALPN = _swqos_data.ALPN
"""The ALPN protocol the entries expect."""

__all__ = [
    "ALPN",
    "CONNECTIONS_PER_MINUTE",
    "DATA_AS_OF",
    "DEFAULT_PROVIDER",
    "MAX_CONCURRENT_STREAMS",
    "MAX_STREAM_BYTES",
    "MIN_TIP_LAMPORTS",
    "TIP_DATA_AS_OF",
    "TIP_RECIPIENTS",
    "BlockhashExpired",
    "CheckErrorKind",
    "CheckedTransaction",
    "ConfigErrorKind",
    "ConfirmErrorKind",
    "ConfirmOptions",
    "ConnectErrorKind",
    "ConnectionInfo",
    "Failed",
    "Landed",
    "Landing",
    "LandingQuery",
    "SendErrorKind",
    "SendReceipt",
    "Swqos",
    "SwqosCheckError",
    "SwqosCommitment",
    "SwqosConfigError",
    "SwqosConfirmError",
    "SwqosConnectError",
    "SwqosError",
    "SwqosIdentity",
    "SwqosProvider",
    "SwqosRegion",
    "SwqosSendError",
    "SwqosWarning",
    "SwqosWarningKind",
    "TimedOut",
    "TransactionFormat",
    "certificate_public_key",
    "check_transaction",
    "client_certificate_der",
    "swqos_confirm",
    "tip_recipient",
]
