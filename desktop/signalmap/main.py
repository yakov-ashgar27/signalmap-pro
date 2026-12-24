"""משגר: מפעיל את השירות המקומי ופותח חלון אפליקציה."""

from __future__ import annotations

import argparse
import json
import logging
import os
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path

import uvicorn

from . import system
from .paths import data_dir
from .server import create_app

IDLE_LIMIT = 180  # חלון ממוזער שולח בקשה לפחות פעם בדקה
log = logging.getLogger("signalmap")


def running_instance() -> str | None:
    """כתובת של עותק שכבר פועל, כדי לא להפעיל שני מגנים במקביל."""
    try:
        info = json.loads((data_dir() / "instance.json").read_text("utf-8"))
        req = urllib.request.Request(f"http://127.0.0.1:{int(info['port'])}/api/health", headers={"X-Token": info["token"]})
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(req, timeout=2) as r:
            return url_for(info["port"], info["token"]) if r.status == 200 else None
    except (OSError, ValueError, KeyError):
        return None


def url_for(port: int, token: str) -> str:
    return f"http://127.0.0.1:{port}/#t={token}"


def find_browser() -> str | None:
    """Edge מותקן בכל Windows 10/11 ויודע לפתוח חלון אפליקציה בלי סרגלים."""
    roots = [os.environ.get(k) for k in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA")]
    for tail in (r"Microsoft\Edge\Application\msedge.exe", r"Google\Chrome\Application\chrome.exe"):
        for root in filter(None, roots):
            if (path := Path(root) / tail).exists():
                return str(path)
    return None


def open_window(url: str) -> subprocess.Popen | None:
    exe = find_browser() if system.WINDOWS else None
    if not exe:
        webbrowser.open(url)
        return None
    return subprocess.Popen([exe, f"--app={url}", f"--user-data-dir={data_dir() / 'window'}", "--window-size=1240,860", "--no-first-run", "--no-default-browser-check", "--disable-features=msEdgeSidebarV2"])


def watch(server: uvicorn.Server, app, window: subprocess.Popen | None) -> None:
    """סוגר את השירות אחרי שהחלון נסגר, ומחזיר כך את הגדרת הפרוקסי."""
    started = time.monotonic()
    while not server.should_exit:
        time.sleep(1)
        quiet = time.monotonic() - app.state.last_seen
        closed = window is not None and window.poll() is not None and time.monotonic() - started > 10
        if quiet > IDLE_LIMIT or (closed and quiet > 6):
            server.should_exit = True


def main() -> None:
    parser = argparse.ArgumentParser(prog="SignalMapPro")
    parser.add_argument("--no-window", action="store_true", help="שירות בלבד; הכתובת מודפסת למסך")
    parser.add_argument("--restore", action="store_true", help="החזרת הגדרת הפרוקסי הקודמת ויציאה")
    parser.add_argument("--port", type=int, default=0)
    args = parser.parse_args()

    logging.basicConfig(filename=data_dir() / "signalmap.log", level=logging.WARNING, format="%(asctime)s %(levelname)s %(name)s %(message)s", encoding="utf-8")
    if args.restore:
        system.proxy_off(system.State())
        return
    if url := running_instance():
        open_window(url)
        return

    app = create_app()
    sock = socket.socket()
    sock.bind(("127.0.0.1", args.port))
    port = sock.getsockname()[1]
    marker = data_dir() / "instance.json"
    marker.write_text(json.dumps({"port": port, "token": app.state.token}), "utf-8")
    url = url_for(port, app.state.token)
    # log_config=None: ב-exe ללא מסוף אין stdout, והגדרת הלוג הרגילה של uvicorn קורסת
    server = uvicorn.Server(uvicorn.Config(app, log_config=None, access_log=False, timeout_graceful_shutdown=3))
    app.state.quit = lambda: setattr(server, "should_exit", True)

    def opener():
        while not server.started:
            if server.should_exit:
                return
            time.sleep(0.05)
        if args.no_window:
            print(url, flush=True)
        else:
            watch(server, app, open_window(url))

    threading.Thread(target=opener, daemon=True).start()
    try:
        server.run(sockets=[sock])
    finally:
        system.proxy_off(system.State())
        marker.unlink(missing_ok=True)
        if app.state.updater.auto:
            app.state.updater.launch(relaunch=False)  # עדכון שכבר ירד מותקן אחרי הסגירה


if __name__ == "__main__":
    try:
        main()
    except Exception:
        log.exception("קריסה בהפעלה")
        sys.exit(1)
