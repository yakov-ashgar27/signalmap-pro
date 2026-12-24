"""עדכון עצמי מ-GitHub Releases. ההתקנה מתבצעת בסגירת התוכנה, או מיד לפי בקשה."""

from __future__ import annotations

import hashlib
import json
import subprocess
import sys
import threading
from pathlib import Path

import httpx

from . import __version__
from .paths import data_dir

RELEASES = "https://github.com/yakov-ashgar27/signalmap-pro/releases/"
MANIFEST = RELEASES + "latest/download/update.json"


def version_code(version: str) -> int:
    major, minor, patch = (int(x) for x in version.split("."))
    return major * 10000 + minor * 100 + patch


class Updater:
    def __init__(self, folder: Path | None = None, manifest: str = MANIFEST, releases: str = RELEASES, installed: bool | None = None):
        self.folder = folder or data_dir() / "updates"
        self.manifest, self.releases = manifest, releases
        # רק עותק שהותקן יכול להתעדכן לבד; גרסה ניידת או הרצה מהקוד - לא
        exe = Path(sys.executable)
        self.installed = installed if installed is not None else getattr(sys, "frozen", False) and (exe.parent / "unins000.exe").exists()
        self.settings = data_dir() / "updates.json"
        self.lock = threading.Lock()
        self.state, self.error, self.latest, self.percent, self.file = "idle", None, None, 0, None

    @property
    def auto(self) -> bool:
        try:
            return bool(json.loads(self.settings.read_text("utf-8"))["auto"])
        except (OSError, ValueError, KeyError):
            return True

    @auto.setter
    def auto(self, on: bool) -> None:
        self.settings.write_text(json.dumps({"auto": on}), "utf-8")

    def status(self) -> dict:
        return {"version": __version__, "latest": self.latest, "state": self.state, "percent": self.percent, "error": self.error, "auto": self.auto}

    def check(self) -> None:
        if not self.lock.acquire(blocking=False):
            return
        try:
            self.state, self.error, self.percent = "working", None, 0
            with httpx.Client(follow_redirects=True, trust_env=False, timeout=20) as client:
                r = client.get(self.manifest)
                r.raise_for_status()
                info = r.json()
                self.latest = str(info["version"])
                if int(info["versionCode"]) <= version_code(__version__):
                    self.state = "current"
                elif not self.installed:
                    self.state = "manual"
                else:
                    self.file = self._download(client, info["windows"])
                    self.state = "ready"
        except (httpx.HTTPError, OSError, ValueError, KeyError) as e:
            self.state = "failed"
            self.error = str(e) if isinstance(e, BadUpdate) else "לא ניתן היה לבדוק עדכון. ננסה שוב מאוחר יותר"
        finally:
            self.lock.release()

    def _download(self, client: httpx.Client, asset: dict) -> Path:
        if not asset["url"].startswith(self.releases):
            raise BadUpdate("כתובת העדכון אינה מוכרת")
        self.folder.mkdir(parents=True, exist_ok=True)
        part, target = self.folder / "setup.part", self.folder / "SignalMapPro-Setup.exe"
        digest, size, done = hashlib.sha256(), int(asset["size"]), 0
        with client.stream("GET", asset["url"]) as r, open(part, "wb") as f:
            r.raise_for_status()
            for chunk in r.iter_bytes(65536):
                done += len(chunk)
                if done > size:
                    break
                f.write(chunk)
                digest.update(chunk)
                self.percent = done * 100 // size
        if digest.hexdigest() != asset["sha256"].lower():
            part.unlink()
            raise BadUpdate("קובץ העדכון פגום ולכן נמחק")
        part.replace(target)
        return target

    def launch(self, relaunch: bool) -> bool:
        """מפעיל את ההתקנה השקטה. התוכנה חייבת להיסגר מיד לאחר מכן."""
        if self.state != "ready" or not self.file:
            return False
        args = [str(self.file), "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART"]
        subprocess.Popen(args + (["/RELAUNCH=1"] if relaunch else []), close_fds=True, creationflags=getattr(subprocess, "DETACHED_PROCESS", 0))
        self.state = "installing"
        return True


class BadUpdate(ValueError):
    """הקובץ שהתקבל אינו מה שפורסם."""
