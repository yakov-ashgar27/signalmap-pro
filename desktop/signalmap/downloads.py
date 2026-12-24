"""תור הורדות עמיד: ממשיך מהבית האחרון (Range), עם השהיה גדלה בין ניסיונות."""

from __future__ import annotations

import asyncio
import re
import uuid
from pathlib import Path
from urllib.parse import unquote, urlsplit

import httpx

from .store import Store


def safe_name(url: str) -> str:
    name = unquote(urlsplit(url).path.rsplit("/", 1)[-1])
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip(" .")[:150]
    if not name or re.fullmatch(r"(con|prn|aux|nul|com\d|lpt\d)(\..*)?", name, re.I):
        name = f"download_{name}" if name else "download.bin"
    return name


class Downloads:
    MAX_ATTEMPTS = 12

    def __init__(self, store: Store, folder: Path, base_delay: float = 1.0):
        self.store, self.folder, self.base_delay = store, folder, base_delay
        self.items = {d["id"]: d for d in store.downloads()}
        self.tasks: dict[str, asyncio.Task] = {}

    def resume_all(self) -> None:
        for d in self.items.values():
            if d["state"] not in ("done", "failed"):
                self._spawn(d)

    def _spawn(self, d: dict) -> None:
        self.tasks[d["id"]] = asyncio.create_task(self._run(d))

    def _target(self, name: str) -> Path:
        path = self.folder / name
        taken = {d["path"] for d in self.items.values()}
        n = 1
        while path.exists() or str(path) in taken:
            path = self.folder / f"{Path(name).stem} ({n}){Path(name).suffix}"
            n += 1
        return path

    def add(self, url: str) -> dict:
        parts = urlsplit(url)
        if parts.scheme not in ("http", "https") or not parts.hostname:
            raise ValueError("כתובת לא תקינה")
        path = self._target(safe_name(url))
        d = {"id": uuid.uuid4().hex, "url": url, "name": path.name, "path": str(path), "state": "queued", "received": 0, "total": None, "attempts": 0, "etag": None, "error": None}
        self.items[d["id"]] = d
        self.store.save_download(d)
        self._spawn(d)
        return d

    def retry(self, ident: str) -> None:
        d = self.items[ident]
        if d["state"] == "failed":
            d.update(state="queued", attempts=0, error=None)
            self._spawn(d)

    async def remove(self, ident: str) -> None:
        """מסיר מהרשימה. קובץ שהושלם נשאר; קובץ חלקי נמחק."""
        d = self.items.pop(ident, None)
        if not d:
            return
        await self._cancel(self.tasks.pop(ident, None))
        self.store.delete_download(ident)
        Path(d["path"] + ".part").unlink(missing_ok=True)

    @staticmethod
    async def _cancel(task: asyncio.Task | None) -> None:
        if task:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)

    async def close(self) -> None:
        for t in list(self.tasks.values()):
            await self._cancel(t)
        for d in self.items.values():
            self.store.save_download(d)

    async def _run(self, d: dict) -> None:
        while True:
            d["attempts"] += 1
            d.update(state="running", error=None)
            before = d["received"]
            try:
                await self._attempt(d)
                d["state"] = "done"
                self.store.save_download(d)
                return
            except httpx.HTTPStatusError as e:
                code = e.response.status_code
                d["error"] = f"השרת החזיר {code}"
                permanent = code < 500 and code not in (408, 425, 429)
            except (httpx.HTTPError, OSError):
                d["error"] = "החיבור נקטע"
                permanent = False
            if d["received"] > before:
                d["attempts"] = 1  # הייתה התקדמות: סופרים מחדש רק ניסיונות רצופים שלא הועילו
            if permanent or d["attempts"] >= self.MAX_ATTEMPTS:
                d["state"] = "failed"
                self.store.save_download(d)
                return
            d["state"] = "waiting"
            self.store.save_download(d)
            await asyncio.sleep(min(60, self.base_delay * 2 ** (d["attempts"] - 1)))

    async def _attempt(self, d: dict) -> None:
        part = Path(d["path"] + ".part")
        have = part.stat().st_size if part.exists() else 0
        headers = {"Accept-Encoding": "identity"}
        if have:
            headers["Range"] = f"bytes={have}-"
            if d["etag"]:
                headers["If-Range"] = d["etag"]
        # trust_env=False: ההורדה לא עוברת דרך המגן עצמו
        async with httpx.AsyncClient(follow_redirects=True, trust_env=False, timeout=httpx.Timeout(20, read=30)) as client:
            async with client.stream("GET", d["url"], headers=headers) as r:
                if r.status_code == 416 and d["total"] == have:
                    part.replace(d["path"])
                    return
                if r.status_code == 416:
                    part.unlink(missing_ok=True)
                    d["received"] = 0
                    raise httpx.ReadError("range mismatch")
                r.raise_for_status()
                resumed = r.status_code == 206 and (r.headers.get("content-range") or "").startswith(f"bytes {have}-")
                if not resumed:
                    have = 0  # השרת לא תומך בהמשך, או שהקובץ השתנה
                    tag = r.headers.get("etag") or ""
                    d["etag"] = tag if tag and not tag.startswith("W/") else r.headers.get("last-modified")
                length = r.headers.get("content-length")
                d["total"] = have + int(length) if length else None
                d["received"] = have
                with open(part, "ab" if resumed else "wb") as f:
                    async for chunk in r.aiter_bytes(65536):
                        f.write(chunk)
                        d["received"] += len(chunk)
        if d["total"] is not None and d["received"] != d["total"]:
            raise httpx.ReadError("short body")
        part.replace(d["path"])
