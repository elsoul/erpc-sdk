"""Which subscriptions get a notification, and which ones the server ends together."""

from __future__ import annotations

from bisect import bisect_left
from collections import OrderedDict
from collections.abc import Callable
from contextlib import suppress
from operator import itemgetter
from typing import TypeVar
from weakref import ref

from ._websocket_transport import Notification, WebSocketJsonRpcTransport, _notification_params
from .errors import ErpcTransportError
from .transport import _valid_id
from .types import JsonRpcId, JsonValue

T = TypeVar("T")


class _End:
    """The last item of a subscription. ``error`` makes what the program gets if it was lost."""

    def __init__(self, lost: bool, error: Callable[[], ErpcTransportError]) -> None:
        self.lost = lost
        self.error = error


class _ById(dict[JsonRpcId, set[T]]):
    """Something of each open subscription, by the id that the server gave it.

    A Solana node gives equal subscriptions of one connection the same id.
    """

    def add(self, subscription_id: JsonRpcId, value: T) -> Callable[[], None]:
        """Keep the value until the returned function is called."""
        equal = self.setdefault(subscription_id, set())
        equal.add(value)

        def remove() -> None:
            equal.discard(value)
            if not equal and self.get(subscription_id) is equal:
                del self[subscription_id]

        return remove


class _Routes:
    """Gives the notifications of a transport to their subscriptions.

    A notification may come before the answer that names its subscription.
    """

    def __init__(self, transport: WebSocketJsonRpcTransport, *, shared: bool = False) -> None:
        self._transport = transport
        # Whether this knows all calls and subscriptions on the transport. If not, it cannot tell
        # what another one still needs, and ends nothing on the server.
        self._shared = shared
        self._remove_listener: Callable[[], None] | None = None
        self._open: _ById[Callable[[JsonValue], None]] = _ById()
        # What ends each open subscription. The server ends equal ones together.
        self.ends: _ById[Callable[[], None]] = _ById()
        # The calls that wait for their answer. A later one has a higher number.
        self._calls: OrderedDict[int, None] = OrderedDict()
        self._newest = 0
        # What arrives meanwhile, by its place, each with the newest call before it.
        self._early: dict[tuple[object, JsonRpcId], list[tuple[int, JsonValue]]] = {}
        self._newest_at_cleanup = 0
        # What the server started for calls that the program gave up: how to end it, by id.
        self._given_up: dict[JsonRpcId, str] = {}

    def add_call(self) -> int:
        """Keep what arrives from now on, for a call that starts a subscription."""
        # Each time anew, because `close` of the transport drops the listener.
        self._stop_listening()
        self._remove_listener = self._transport.on_notification(self._receive)
        self._newest += 1
        self._calls[self._newest] = None
        return self._newest

    def end_call(self, call: int) -> None:
        """Forget this call, and drop what no other call needs."""
        self._calls.pop(call, None)
        oldest = next(iter(self._calls), None)
        if oldest is None:
            self._early.clear()
            self._end_given_up()
        elif oldest > self._newest_at_cleanup:
            # This looks at everything. It does so again only when all calls of now have ended,
            # so that many calls at once stay fast.
            kept = {key: self._since(oldest, key) for key in self._early}
            self._early = {key: values for key, values in kept.items() if values}
            self._newest_at_cleanup = self._newest
        self._stop_when_unused()

    def give_up(self, call: int, answer: JsonValue, unsubscribe_method: str) -> None:
        """Forget this call. If its answer has come, the server has to end the subscription."""
        if self._shared and _valid_id(answer):
            self._given_up[answer] = unsubscribe_method
            self._transport.on_end(self._forget_given_up)
        self.end_call(call)

    def _forget_given_up(self, lost: bool) -> None:
        self._given_up.clear()

    def _end_given_up(self) -> None:
        # Not while a call waits, or when the program has others here, which are not known. The
        # server may give them the same id, and ends both together.
        given_up, self._given_up = self._given_up, {}
        for subscription_id, unsubscribe_method in given_up.items():
            if subscription_id not in self._open and not self._transport._has_others:
                self._transport._send_only(unsubscribe_method, [subscription_id])

    def add(
        self, call: int, subscription_id: JsonRpcId, receive: Callable[[JsonValue], None]
    ) -> Callable[[], None]:
        """Hand over what arrived since the call, and all that comes until it is removed."""
        if call in self._calls:
            for _, value in self._since(call, self._place(subscription_id)):
                receive(value)
        remove_receiver = self._open.add(subscription_id, receive)
        self.end_call(call)

        def remove() -> None:
            remove_receiver()
            self._stop_when_unused()

        return remove

    def _place(self, subscription_id: JsonRpcId) -> tuple[object, JsonRpcId]:
        # On the next connection, an id may mean another subscription.
        return getattr(self._transport, "_connection", None), subscription_id

    def _since(self, call: int, place: tuple[object, JsonRpcId]) -> list[tuple[int, JsonValue]]:
        early = self._early.get(place, [])
        return early[bisect_left(early, call, key=itemgetter(0)) :]

    def _receive(self, notification: Notification) -> None:
        params = _notification_params(notification)
        if params is None:
            return
        subscription_id, value = params
        if self._calls:
            early = self._early.setdefault(self._place(subscription_id), [])
            early.append((self._newest, value))
        for receive in tuple(self._open.get(subscription_id, ())):
            receive(value)

    def _stop_when_unused(self) -> None:
        if not self._open and not self._calls:
            self._stop_listening()

    def _stop_listening(self) -> None:
        remove, self._remove_listener = self._remove_listener, None
        if remove is not None:
            # A transport of your own may have dropped it with its connection.
            with suppress(Exception):
                remove()


def _shared_routes(transport: WebSocketJsonRpcTransport) -> _Routes | None:
    """The routes of all subscriptions on this transport.

    A transport of your own may drop its listeners with a connection, and not tell. There, each
    subscription has a listener of its own, so that one of the old connection gets nothing from
    the next.
    """
    listen = getattr(type(transport), "on_notification", None)
    if listen is not WebSocketJsonRpcTransport.on_notification:
        return None
    known = transport._subscription_routes
    routes = known() if known is not None else None
    if not isinstance(routes, _Routes):
        routes = _Routes(transport, shared=True)
        transport._subscription_routes = ref(routes)
    return routes
