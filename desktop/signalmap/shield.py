"""פרוקסי HTTP מקומי: חוסם דומיינים ומנסה שוב חיבורים שנכשלו.

HTTPS עובר כמנהרה מוצפנת (CONNECT). הפרוקסי רואה שם שרת בלבד, אינו מפענח
תוכן ואינו מתקין תעודות. לכן ניסיון חוזר אפשרי רק בשלב פתיחת החיבור.
"""

from __future__ import annotations

import asyncio
from urllib.parse import urlsplit

BACKOFF = (0, 0.6, 1.5)
MAX_HEAD = 64 * 1024


class Shield:
    def __init__(self):
        self.blocked: frozenset[str] = frozenset()
        self.server: asyncio.Server | None = None
        self.port = 0
        self.tasks: set[asyncio.Task] = set()
        self.reset()

    def reset(self) -> None:
        self.stats = {"requests": 0, "blocked": 0, "retries": 0, "rescued": 0}

    def is_blocked(self, host: str) -> bool:
        parts = host.lower().rstrip(".").split(".")
        return any(".".join(parts[i:]) in self.blocked for i in range(len(parts) - 1))

    async def start(self, domains: list[str]) -> int:
        self.blocked = frozenset(d.lower() for d in domains)
        if not self.server:
            self.reset()
            self.server = await asyncio.start_server(self._client, "127.0.0.1", 0, limit=MAX_HEAD)
            self.port = self.server.sockets[0].getsockname()[1]
        return self.port

    async def stop(self) -> None:
        if self.server:
            self.server.close()
            self.server = None
            for t in list(self.tasks):
                t.cancel()
            await asyncio.gather(*self.tasks, return_exceptions=True)

    async def _connect(self, host: str, port: int):
        for attempt, delay in enumerate(BACKOFF):
            if attempt:
                self.stats["retries"] += 1
                await asyncio.sleep(delay)
            try:
                pair = await asyncio.wait_for(asyncio.open_connection(host, port), 8)
                if attempt:
                    self.stats["rescued"] += 1
                return pair
            except (OSError, asyncio.TimeoutError):
                continue
        return None

    async def _client(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        task = asyncio.current_task()
        self.tasks.add(task)
        upstream = None
        try:
            head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), 30)
            first, _, rest = head.partition(b"\r\n")
            method, target, version = first.decode("latin-1").split(" ", 2)
            tunnel = method.upper() == "CONNECT"
            url = urlsplit(f"//{target}" if tunnel else target)
            host, port = url.hostname, url.port or (443 if tunnel else 80)
            if not host or (not tunnel and url.scheme != "http"):
                raise ValueError(target)
            self.stats["requests"] += 1
            if self.is_blocked(host):
                self.stats["blocked"] += 1
                await self._answer(writer, "403 Blocked by SignalMap Shield")
                return
            upstream = await self._connect(host, port)
            if not upstream:
                await self._answer(writer, "504 Upstream unreachable")
                return
            if tunnel:
                writer.write(b"HTTP/1.1 200 Connection established\r\n\r\n")
                await writer.drain()
            else:
                skip = (b"proxy-", b"connection:", b"keep-alive:")
                lines = [x for x in rest.split(b"\r\n") if x and not x.lower().startswith(skip)]
                path = (url.path or "/") + (f"?{url.query}" if url.query else "")
                upstream[1].write(b"\r\n".join([f"{method} {path} {version}".encode("latin-1"), *lines, b"Connection: close", b"", b""]))
                await upstream[1].drain()
            up = asyncio.create_task(self._pipe(reader, upstream[1]))
            try:
                await self._pipe(upstream[0], writer)
            finally:
                up.cancel()
                await asyncio.gather(up, return_exceptions=True)
        except (ValueError, OSError, asyncio.IncompleteReadError, asyncio.LimitOverrunError, asyncio.TimeoutError):
            pass
        finally:
            self.tasks.discard(task)
            for w in (writer, upstream and upstream[1]):
                if w:
                    w.close()

    @staticmethod
    async def _answer(writer: asyncio.StreamWriter, status: str) -> None:
        writer.write(f"HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".encode())
        await writer.drain()

    @staticmethod
    async def _pipe(src: asyncio.StreamReader, dst: asyncio.StreamWriter) -> None:
        try:
            while data := await src.read(65536):
                dst.write(data)
                await dst.drain()
            if dst.can_write_eof():
                dst.write_eof()
        except OSError:
            pass
