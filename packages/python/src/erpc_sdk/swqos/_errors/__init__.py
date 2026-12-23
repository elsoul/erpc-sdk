"""Errors, one type per stage: configuration, check, connect, send, confirm.

Every error names the next thing to do (`next_step`), and none of them carries
the identity's secret key, or the file path or variable name an identity was
read from.
"""

from ._base import SwqosError, peer_text
from ._check import CheckErrorKind, SwqosCheckError
from ._config import ConfigErrorKind, SwqosConfigError
from ._confirm import ConfirmErrorKind, SwqosConfirmError
from ._connect import ConnectErrorKind, SwqosConnectError
from ._send import SendErrorKind, SwqosSendError

__all__ = [
    "CheckErrorKind",
    "ConfigErrorKind",
    "ConfirmErrorKind",
    "ConnectErrorKind",
    "SendErrorKind",
    "SwqosCheckError",
    "SwqosConfigError",
    "SwqosConfirmError",
    "SwqosConnectError",
    "SwqosError",
    "SwqosSendError",
    "peer_text",
]
