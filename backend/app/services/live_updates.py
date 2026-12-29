"""Tells every open bidding page that something changed.

The message holds no auction data. Each page then asks the API again with its own sign-in, so a
customer can never receive more than the API would give them. The list of open pages is kept in
this process; with several server processes the pages still refresh every few seconds by themselves.
"""

from fastapi import WebSocket


class LiveUpdates:
    def __init__(self) -> None:
        self._sockets: set[WebSocket] = set()

    def add(self, socket: WebSocket) -> None:
        self._sockets.add(socket)

    def remove(self, socket: WebSocket) -> None:
        self._sockets.discard(socket)

    async def changed(self) -> None:
        for socket in list(self._sockets):
            try:
                await socket.send_json({"type": "changed"})
            except Exception:  # the page was closed; it is not worth failing the others
                self.remove(socket)


live_updates = LiveUpdates()
