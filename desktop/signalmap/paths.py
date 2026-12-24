from __future__ import annotations

import os
import sys
from pathlib import Path


def data_dir() -> Path:
    base = os.environ.get("SIGNALMAP_DATA") or os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~/.local/share"), "SignalMapPro")
    path = Path(base)
    path.mkdir(parents=True, exist_ok=True)
    return path


def web_dir() -> Path:
    bundled = getattr(sys, "_MEIPASS", None)
    return Path(bundled) / "web" if bundled else Path(__file__).resolve().parents[2] / "web"


def downloads_dir() -> Path:
    path = Path(os.environ.get("SIGNALMAP_DOWNLOADS") or Path.home() / "Downloads")
    path.mkdir(parents=True, exist_ok=True)
    return path
