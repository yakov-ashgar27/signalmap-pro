"""ה-API המקומי. מאזין ב-127.0.0.1 בלבד ודורש אסימון שנוצר מחדש בכל הפעלה."""

from __future__ import annotations

import re
import secrets
import threading
import time
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from . import __version__, netprobe, system, wifi
from .downloads import Downloads
from .paths import data_dir, downloads_dir, web_dir
from .shield import Shield
from .store import Store
from .updater import Updater

CSP = (
    "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
    "connect-src 'self' https://speed.cloudflare.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
)
MAX_BODY = 5_000_000


class HostIn(BaseModel):
    host: str = Field(pattern=r"^\d{1,3}(\.\d{1,3}){3}$")


class DnsIn(BaseModel):
    server: str


class MtuIn(BaseModel):
    mtu: int


class OnIn(BaseModel):
    on: bool


class ShieldIn(BaseModel):
    on: bool
    domains: list[str] = Field(default=[], max_length=20000)


class UrlIn(BaseModel):
    url: str = Field(max_length=4000)


class PanelIn(BaseModel):
    panel: str


def create_app(token: str | None = None) -> FastAPI:
    token = token or secrets.token_urlsafe(24)
    store = Store(data_dir() / "signalmap.db")
    state = system.State()
    shield = Shield()
    downloads = Downloads(store, downloads_dir())
    pinger = netprobe.Pinger()
    updater = Updater()

    @asynccontextmanager
    async def lifespan(_app):
        system.proxy_off(state)  # שארית מסגירה פתאומית
        downloads.resume_all()
        yield
        system.proxy_off(state)
        await shield.stop()
        await downloads.close()

    app = FastAPI(title="SignalMap Pro", version=__version__, lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.token = token
    app.state.last_seen = time.monotonic()
    app.state.shield = shield
    app.state.updater = updater
    app.state.quit = lambda: None

    @app.middleware("http")
    async def guard(request: Request, call_next):
        # בדיקת Host מונעת DNS rebinding; האסימון מונע גישה מאתרים ומתוכנות אחרות.
        if request.url.hostname not in ("127.0.0.1", "localhost"):
            return JSONResponse({"detail": "forbidden"}, 403)
        if request.url.path.startswith("/api/"):
            if not secrets.compare_digest(request.headers.get("x-token", "").encode(), token.encode()):
                return JSONResponse({"detail": "forbidden"}, 403)
            if int(request.headers.get("content-length") or 0) > MAX_BODY:
                return JSONResponse({"detail": "הבקשה גדולה מדי"}, 413)
            app.state.last_seen = time.monotonic()
        response = await call_next(request)
        response.headers["Content-Security-Policy"] = CSP
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Cache-Control"] = "no-cache"
        return response

    @app.exception_handler(system.UserError)
    async def user_error(_request, exc):
        return JSONResponse({"detail": str(exc)}, 409)

    @app.get("/api/health")
    def health():
        return {"version": __version__, "windows": wifi.WINDOWS}

    @app.get("/api/snapshot")
    def snapshot():
        try:
            w = wifi.current()
        except wifi.AccessDenied:
            return {"transport": "unknown", "wifi": None, "cell": None, "permission": False}
        return {"transport": ("ethernet" if wifi.wired() else "wifi") if w else "unknown", "wifi": w, "cell": None}

    @app.post("/api/ping")
    def ping(body: HostIn):
        return pinger.ping(body.host)

    @app.get("/api/scan")
    def scan():
        try:
            return wifi.scan()
        except wifi.AccessDenied as e:
            raise HTTPException(403, "Windows חוסם סריקת Wi-Fi. יש להפעיל גישה למיקום בהגדרות הפרטיות") from e

    @app.get("/api/dns")
    def dns():
        return netprobe.dns_benchmark(system.active_interface()["dns"])

    @app.post("/api/mtu")
    def mtu(body: HostIn):
        return {"path": netprobe.path_mtu(body.host), "current": system.active_interface()["mtu"]}

    @app.post("/api/apply/dns")
    def apply_dns(body: DnsIn):
        system.apply_dns(body.server, state)
        return {"ok": True}

    @app.post("/api/apply/mtu")
    def apply_mtu(body: MtuIn):
        system.apply_mtu(body.mtu, state)
        return {"ok": True}

    @app.get("/api/changes")
    def changes():
        data = state.read()
        return {"dns": "dns" in data, "mtu": "mtu" in data}

    @app.post("/api/revert")
    def revert():
        system.revert(state)
        return {"ok": True}

    @app.post("/api/metered")
    def metered(body: OnIn):
        w = wifi.current()
        if not w:
            raise HTTPException(409, "אפשר להגדיר רשת מדודה רק כשמחוברים ל-Wi-Fi")
        system.set_metered(w["profile"], body.on)
        state.put("metered", w["profile"] if body.on else None)
        return {"ok": True}

    def shield_status():
        return {"on": shield.server is not None, "metered": "metered" in state.read(), **shield.stats}

    @app.get("/api/shield")
    async def get_shield():
        return shield_status()

    @app.post("/api/shield")
    async def set_shield(body: ShieldIn):
        if body.on:
            if not wifi.WINDOWS:
                raise HTTPException(409, "המגן זמין רק ב-Windows")
            port = await shield.start(body.domains)
            try:
                await run_in_threadpool(system.proxy_on, port, state)
            except Exception:
                await shield.stop()
                raise
        else:
            await run_in_threadpool(system.proxy_off, state)
            await shield.stop()
        return shield_status()

    @app.get("/api/downloads")
    async def list_downloads():
        return [{k: d[k] for k in ("id", "name", "state", "received", "total", "attempts", "error")} for d in downloads.items.values()]

    @app.post("/api/downloads")
    async def add_download(body: UrlIn):
        try:
            return {"id": downloads.add(body.url)["id"]}
        except ValueError as e:
            raise HTTPException(422, str(e)) from e

    @app.post("/api/downloads/{ident}/retry")
    async def retry_download(ident: str):
        if ident not in downloads.items:
            raise HTTPException(404, "ההורדה לא נמצאה")
        downloads.retry(ident)
        return {"ok": True}

    @app.delete("/api/downloads/{ident}")
    async def delete_download(ident: str):
        await downloads.remove(ident)
        return {"ok": True}

    @app.post("/api/settings")
    def settings(body: PanelIn):
        system.open_settings(body.panel)
        return {"ok": True}

    @app.get("/api/update")
    def update_status():
        return updater.status()

    @app.post("/api/update/check")
    def update_check():
        updater.check()
        return updater.status()

    @app.post("/api/update/install")
    def update_install():
        if not updater.launch(relaunch=True):
            raise HTTPException(409, "אין עדכון מוכן")
        threading.Timer(0.5, app.state.quit).start()
        return updater.status()

    @app.post("/api/update/auto")
    def update_auto(body: OnIn):
        updater.auto = body.on
        return updater.status()

    @app.get("/api/maps")
    def list_maps():
        return store.maps()

    @app.put("/api/maps/{ident}")
    def save_map(ident: str, body: dict):
        if body.get("id") != ident or not re.fullmatch(r"[0-9a-zA-Z_-]{1,64}", ident):
            raise HTTPException(422, "מזהה מפה לא תקין")
        store.save_map(body)
        return {"ok": True}

    @app.delete("/api/maps/{ident}")
    def delete_map(ident: str):
        store.delete_map(ident)
        return {"ok": True}

    app.mount("/", StaticFiles(directory=web_dir(), html=True))
    return app
