import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))


@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    monkeypatch.setenv("SIGNALMAP_DATA", str(tmp_path / "data"))
    monkeypatch.setenv("SIGNALMAP_DOWNLOADS", str(tmp_path / "dl"))
