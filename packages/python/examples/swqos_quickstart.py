"""SWQoS Premium quick start.

Connects with the identity in `ERPC_SWQOS_IDENTITY` (a Solana keypair JSON array, the QUIC
credential, never a transaction signer) and prints each region's handshake time and server
identity.

    python swqos_quickstart.py london
    python swqos_quickstart.py frankfurt amsterdam
    python swqos_quickstart.py --nearest 2
    python swqos_quickstart.py london --endpoint "$ERPC_SWQOS_ENDPOINT"

To send one transaction you already signed, pass it as base64 with `--transaction <base64>` or
`SWQOS_SIGNED_TRANSACTION`. The example sends it once, waits until whoever answered the
connection acknowledges the bytes, and, when `ERPC_API_KEY` is set, reads whether it landed.

A failure prints the error, which carries the next step to take, and exits with status 1.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import binascii
import os
import socket
import sys

from erpc_sdk import ErpcClient, ErpcClientConfig
from erpc_sdk.swqos import Swqos, SwqosError, SwqosRegion, swqos_confirm

IDENTITY_VARIABLE = "ERPC_SWQOS_IDENTITY"
"""The environment variable holding the identity keypair JSON."""

ACKNOWLEDGE_TIMEOUT = 5.0
"""Seconds to wait for the acknowledgement of the bytes."""


def parse_arguments(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Connect to SWQoS Premium entries.")
    parser.add_argument(
        "regions",
        nargs="*",
        choices=[region.value for region in SwqosRegion],
        metavar="region",
        help="a region to connect to: " + ", ".join(region.value for region in SwqosRegion),
    )
    parser.add_argument("--nearest", type=int, help="keep the N regions with the fastest handshake")
    parser.add_argument(
        "--endpoint",
        action="append",
        metavar="HOST:PORT",
        help="the address the dashboard shows for the one region you subscribed to",
    )
    parser.add_argument(
        "--transaction",
        default=os.environ.get("SWQOS_SIGNED_TRANSACTION"),
        metavar="BASE64",
        help="a signed transaction to send once",
    )
    arguments = parser.parse_args(argv)
    if arguments.endpoint is not None:
        if len(arguments.endpoint) > 1:
            parser.error("supply only one subscription endpoint")
        if len(arguments.regions) != 1:
            parser.error("--endpoint needs exactly one subscribed region")
        if arguments.nearest is not None:
            parser.error("--endpoint and --nearest cannot be used together")
    return arguments


async def resolve(endpoint: str) -> str:
    """The first address of `HOST:PORT` as `IP:PORT`, the form `Swqos.connect` takes."""
    host, _, port = endpoint.rpartition(":")
    if not host or not port.isdigit():
        raise ValueError("--endpoint needs HOST:PORT")
    loop = asyncio.get_running_loop()
    try:
        found = await loop.getaddrinfo(host.strip("[]"), int(port), type=socket.SOCK_DGRAM)
    except socket.gaierror as error:
        raise ValueError(f"the --endpoint host {host} did not resolve ({error.strerror})") from None
    if not found:
        raise ValueError("subscription endpoint has no address")
    family, _, _, _, address = found[0]
    ip = str(address[0])
    return f"[{ip}]:{address[1]}" if family == socket.AF_INET6 else f"{ip}:{address[1]}"


async def run(arguments: argparse.Namespace) -> None:
    regions = [SwqosRegion(name) for name in arguments.regions]
    endpoints = None
    if arguments.endpoint is not None:
        endpoints = {regions[0]: await resolve(arguments.endpoint[0])}
    nearest = arguments.nearest
    if not regions or nearest is not None:
        nearest = 2 if nearest is None else nearest
    async with await Swqos.connect(
        identity_env=IDENTITY_VARIABLE,
        regions=regions or None,
        nearest=nearest,
        endpoints=endpoints,
    ) as swqos:
        print(f"identity {swqos.identity}")
        for connection in swqos.connections:
            print(
                f"{connection.region.value:<10} {connection.address:<22} "
                f"handshake {connection.handshake * 1e3:>7.1f} ms  "
                f"server {connection.server_identity or '-'}"
            )
        for warning in swqos.warnings:
            print(f"warning: {warning}")
        if arguments.transaction:
            await send(swqos, arguments.transaction)


async def send(swqos: Swqos, transaction: str) -> None:
    try:
        signed = base64.b64decode(transaction.strip(), validate=True)
    except (binascii.Error, ValueError):
        raise ValueError("the transaction is not valid base64") from None
    sent = await swqos.send(signed)
    print(f"sent {sent.signature} to {sent.region.value} ({sent.size} bytes)")
    async with asyncio.timeout(ACKNOWLEDGE_TIMEOUT):
        await sent.acknowledged()
    print("whoever answered the connection acknowledged every byte")
    api_key = os.environ.get("ERPC_API_KEY")
    if api_key:
        async with ErpcClient(ErpcClientConfig(api_key)) as erpc:
            print(f"landing: {await swqos_confirm(erpc.solana, sent)}")


def main(argv: list[str] | None = None) -> int:
    arguments = parse_arguments(sys.argv[1:] if argv is None else argv)
    if not os.environ.get(IDENTITY_VARIABLE):
        print(
            f"error: {IDENTITY_VARIABLE} is not set. Set it to the identity keypair JSON, "
            f'for example export {IDENTITY_VARIABLE}="$(cat <path of your keypair file>)".',
            file=sys.stderr,
        )
        return 1
    try:
        asyncio.run(run(arguments))
    except SwqosError as error:
        # The message already carries the next step; `error.next_step()` returns just that
        # sentence.
        print(f"error ({type(error).__name__}, {error.kind.value}): {error}", file=sys.stderr)
        return 1
    except TimeoutError:
        print(
            f"error: no acknowledgement within {ACKNOWLEDGE_TIMEOUT:g} s. "
            "The bytes may have arrived; read the landing status before sending them again.",
            file=sys.stderr,
        )
        return 1
    except ValueError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
