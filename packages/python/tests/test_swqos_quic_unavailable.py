"""Without the `swqos` extra the package still imports and checks transactions; only
`Swqos.connect` needs the QUIC client, and says how to install it."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

_ROOT = Path(__file__).resolve().parents[3]
_VALID = next(
    entry["hex"]
    for entry in json.loads((_ROOT / "registry" / "swqos-check-vectors.json").read_text())[
        "vectors"
    ]
    if entry["name"] == "legacy_valid"
)

# `aioquic` is made unimportable before anything else loads, as in an environment where the
# extra was not installed.
_SCRIPT = """
import asyncio, json, sys

sys.modules["aioquic"] = None
import erpc_sdk.swqos as swqos

checked = swqos.check_transaction(bytes.fromhex(sys.argv[1]))
loaded = sorted(name for name in sys.modules if name.startswith("erpc_sdk.swqos._quic"))

async def connect():
    try:
        await swqos.Swqos.connect(
            identity=swqos.SwqosIdentity.from_seed(bytes(32)), regions=[swqos.SwqosRegion.LONDON]
        )
    except swqos.SwqosConfigError as error:
        return {"kind": error.kind.value, "next_step": error.next_step(), "text": str(error)}

print(json.dumps({"size": checked.size, "quic_loaded": loaded, "error": asyncio.run(connect())}))
"""


def test_without_aioquic_the_package_imports_and_checks_but_connect_says_how_to_install_it(
    tmp_path: Path,
) -> None:
    completed = subprocess.run(
        [sys.executable, "-c", _SCRIPT, _VALID],
        capture_output=True,
        text=True,
        timeout=60,
        cwd=tmp_path,
    )

    assert completed.returncode == 0, completed.stderr
    seen = json.loads(completed.stdout)
    assert seen["size"] == len(bytes.fromhex(_VALID))
    assert seen["quic_loaded"] == []
    assert seen["error"]["kind"] == "quic_unavailable"
    assert 'pip install "erpc-sdk[swqos]>0.12.0"' in seen["error"]["next_step"]
    assert 'pip install "erpc-sdk[swqos]>0.12.0"' in seen["error"]["text"]
