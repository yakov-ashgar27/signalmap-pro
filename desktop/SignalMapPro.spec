# pyinstaller --noconfirm SignalMapPro.spec
# ONEFILE=1 -> קובץ נייד יחיד; אחרת תיקייה, שממנה Inno Setup בונה את ההתקנה (נפתח מהר יותר).
import os

onefile = os.environ.get("ONEFILE") == "1"
a = Analysis(
    ["run.py"],
    pathex=["."],
    datas=[("../web", "web")],
    hiddenimports=["uvicorn.loops.auto", "uvicorn.loops.asyncio", "uvicorn.protocols.http.auto", "uvicorn.protocols.http.h11_impl", "uvicorn.protocols.websockets.auto", "uvicorn.lifespan.on"],
    excludes=["tkinter", "matplotlib", "numpy", "PIL"],
)
pyz = PYZ(a.pure)
common = dict(name="SignalMapPro", icon="icon.ico", console=False, upx=False)
if onefile:
    exe = EXE(pyz, a.scripts, a.binaries, a.datas, **{**common, "name": "SignalMapPro-Portable"})
else:
    exe = EXE(pyz, a.scripts, exclude_binaries=True, **common)
    coll = COLLECT(exe, a.binaries, a.datas, name="SignalMapPro", upx=False)
