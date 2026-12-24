"""נתוני Wi-Fi אמיתיים מ-Windows.

המקור הראשי הוא Native Wifi API (wlanapi.dll): הוא מחזיר dBm מדויק ואינו תלוי
בשפת המערכת. הפלט של netsh מתורגם (גם לעברית) ומציג עוצמה באחוזים, ולכן הוא
משמש כגיבוי בלבד ומפוענח לפי צורת הערכים ולא לפי שמות השדות.
"""

from __future__ import annotations

import ctypes
import re
import subprocess
import sys
import time
from ctypes import POINTER, Structure, byref, c_ubyte, c_ulong, c_ulonglong, c_ushort, c_void_p, cast

WINDOWS = sys.platform == "win32"
# c_ulong הוא 32 סיביות ב-Windows אך 64 בלינוקס; uint32 מפורש שומר על אותו מבנה גם בבדיקות.
DWORD = ctypes.c_uint32
LONG = ctypes.c_int32
ACCESS_DENIED = 5


class AccessDenied(Exception):
    """Windows 11 דורש הרשאת מיקום כדי לחשוף נתוני רשת אלחוטית."""


def channel_of(mhz: int) -> tuple[str | None, int | None]:
    """תדר במגה-הרץ -> (תחום, ערוץ)."""
    if 2412 <= mhz <= 2472:
        return "2.4", (mhz - 2407) // 5
    if mhz == 2484:
        return "2.4", 14
    if 5160 <= mhz <= 5885:
        return "5", (mhz - 5000) // 5
    if mhz == 5935:
        return "6", 2
    if 5955 <= mhz <= 7115:
        return "6", (mhz - 5950) // 5
    return None, None


# ---------------------------------------------------------------- מבני wlanapi


class GUID(Structure):
    _fields_ = [("a", DWORD), ("b", c_ushort), ("c", c_ushort), ("d", c_ubyte * 8)]


class SSID(Structure):
    _fields_ = [("length", DWORD), ("raw", c_ubyte * 32)]

    @property
    def text(self) -> str:
        return bytes(self.raw[: min(self.length, 32)]).decode("utf-8", "replace")


class InterfaceInfo(Structure):
    _fields_ = [("guid", GUID), ("description", c_ushort * 256), ("state", DWORD)]


class InterfaceList(Structure):
    _fields_ = [("count", DWORD), ("index", DWORD), ("items", InterfaceInfo * 1)]


class Association(Structure):
    _fields_ = [("ssid", SSID), ("bss_type", DWORD), ("bssid", c_ubyte * 6), ("phy", DWORD), ("phy_index", DWORD),
                ("quality", DWORD), ("rx_kbps", DWORD), ("tx_kbps", DWORD)]


class Connection(Structure):
    _fields_ = [("state", DWORD), ("mode", DWORD), ("profile", c_ushort * 256), ("assoc", Association), ("security", DWORD * 4)]


class RateSet(Structure):
    _fields_ = [("length", DWORD), ("rates", c_ushort * 126)]


class BssEntry(Structure):
    _fields_ = [("ssid", SSID), ("phy_id", DWORD), ("bssid", c_ubyte * 6), ("bss_type", DWORD), ("phy", DWORD), ("rssi", LONG),
                ("quality", DWORD), ("in_reg", c_ubyte), ("beacon", c_ushort), ("timestamp", c_ulonglong), ("host_timestamp", c_ulonglong),
                ("capability", c_ushort), ("khz", DWORD), ("rates", RateSet), ("ie_offset", DWORD), ("ie_size", DWORD)]


class IfRow(Structure):
    _fields_ = [("name", c_ushort * 256), ("index", DWORD), ("type", DWORD), ("rest", c_ubyte * 340)]


CONNECTED = 1
OP_CONNECTION, OP_RSSI = 7, 0x10000102


def _wide(raw) -> str:
    return bytes(raw).decode("utf-16-le", "replace").split("\0", 1)[0]


def _mac(raw) -> str:
    return ":".join(f"{b:02x}" for b in raw)


class WlanApi:
    def __init__(self):
        self.dll = ctypes.WinDLL("wlanapi.dll")
        self.dll.WlanFreeMemory.argtypes = [c_void_p]
        self.dll.WlanFreeMemory.restype = None
        self.dll.WlanEnumInterfaces.argtypes = [c_void_p, c_void_p, POINTER(c_void_p)]
        self.dll.WlanQueryInterface.argtypes = [c_void_p, POINTER(GUID), c_ulong, c_void_p, POINTER(DWORD), POINTER(c_void_p), c_void_p]
        self.dll.WlanGetNetworkBssList.argtypes = [c_void_p, POINTER(GUID), c_void_p, c_ulong, ctypes.c_int, c_void_p, POINTER(c_void_p)]
        self.dll.WlanScan.argtypes = [c_void_p, POINTER(GUID), c_void_p, c_void_p, c_void_p]
        self.handle = c_void_p()
        version = DWORD()
        code = self.dll.WlanOpenHandle(DWORD(2), None, byref(version), byref(self.handle))
        if code:
            raise OSError(code, "WlanOpenHandle")

    @staticmethod
    def _check(code: int, what: str):
        if code == ACCESS_DENIED:
            raise AccessDenied(what)
        if code:
            raise OSError(code, what)

    def interface(self) -> tuple[GUID, bool] | None:
        """הממשק המחובר, ואם אין - הראשון."""
        ptr = c_void_p()
        self._check(self.dll.WlanEnumInterfaces(self.handle, None, byref(ptr)), "WlanEnumInterfaces")
        try:
            head = cast(ptr, POINTER(InterfaceList)).contents
            items = (InterfaceInfo * head.count).from_address(ptr.value + InterfaceList.items.offset)
            rows = [(GUID.from_buffer_copy(i.guid), i.state == CONNECTED) for i in items]
        finally:
            self.dll.WlanFreeMemory(ptr)
        return next((r for r in rows if r[1]), rows[0] if rows else None)

    def _query(self, guid: GUID, op: int, kind):
        size, ptr = DWORD(), c_void_p()
        self._check(self.dll.WlanQueryInterface(self.handle, byref(guid), op, None, byref(size), byref(ptr), None), "WlanQueryInterface")
        try:
            return kind.from_buffer_copy(ctypes.string_at(ptr, ctypes.sizeof(kind)))
        finally:
            self.dll.WlanFreeMemory(ptr)

    def networks(self, guid: GUID) -> list[dict]:
        ptr = c_void_p()
        self._check(self.dll.WlanGetNetworkBssList(self.handle, byref(guid), None, 3, 0, None, byref(ptr)), "WlanGetNetworkBssList")
        try:
            count = ctypes.c_uint32.from_address(ptr.value + 4).value
            size = ctypes.sizeof(BssEntry)
            out = []
            for i in range(count):
                e = BssEntry.from_address(ptr.value + 8 + i * size)
                band, channel = channel_of(e.khz // 1000)
                out.append({"ssid": e.ssid.text, "bssid": _mac(e.bssid), "dbm": e.rssi, "band": band, "channel": channel, "freq": e.khz // 1000})
            return out
        finally:
            self.dll.WlanFreeMemory(ptr)

    def current(self) -> dict | None:
        found = self.interface()
        if not found or not found[1]:
            return None
        guid = found[0]
        c = self._query(guid, OP_CONNECTION, Connection)
        a = c.assoc
        bssid = _mac(a.bssid)
        entry = next((n for n in self.networks(guid) if n["bssid"] == bssid), None)
        try:
            dbm = self._query(guid, OP_RSSI, LONG).value
        except OSError:  # חלק ממנהלי ההתקן אינם תומכים בשאילתה
            dbm = None
        if dbm is None or not -120 <= dbm < 0:
            dbm = entry["dbm"] if entry else round(a.quality / 2 - 100)
        return {
            "ssid": a.ssid.text, "bssid": bssid, "dbm": dbm, "profile": _wide(c.profile), "linkMbps": round(a.rx_kbps / 1000),
            "band": entry and entry["band"], "channel": entry and entry["channel"], "freq": entry and entry["freq"],
        }

    def wired(self) -> bool:
        """האם התעבורה יוצאת דרך כבל. אם כן, ה-Ping אינו מודד את ה-Wi-Fi."""
        ip = ctypes.WinDLL("iphlpapi.dll")
        found = self.interface()
        best, mine, luid = DWORD(), DWORD(), c_ulonglong()
        if not found or ip.GetBestInterface(DWORD(0x01010101), byref(best)):
            return False
        ip.ConvertInterfaceGuidToLuid(byref(found[0]), byref(luid))
        ip.ConvertInterfaceLuidToIndex(byref(luid), byref(mine))
        if best.value == mine.value:
            return False
        row = IfRow(index=best.value)
        return ip.GetIfEntry(byref(row)) == 0 and row.type == 6  # ethernetCsmacd

    def scan(self, wait: float = 4.0) -> list[dict]:
        found = self.interface()
        if not found:
            return []
        self.dll.WlanScan(self.handle, byref(found[0]), None, None, None)
        time.sleep(wait)  # המפרט של Windows דורש שהסריקה תסתיים בתוך 4 שניות
        return self.networks(found[0])


# ---------------------------------------------------------------- גיבוי: netsh

MAC = re.compile(r"\b[0-9a-f]{2}(?::[0-9a-f]{2}){5}\b", re.I)


def run_netsh(*args: str) -> str:
    r = subprocess.run(["netsh", *args], capture_output=True, encoding="oem" if WINDOWS else "utf-8", errors="replace", timeout=10,
                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    return r.stdout


def _pairs(text: str):
    for line in text.splitlines():
        key, sep, value = line.partition(":")
        if sep:
            yield key.strip(), value.strip()


def _band(channel: int | None) -> str | None:
    return None if channel is None else "2.4" if channel <= 14 else "5"


def parse_interfaces(text: str) -> dict | None:
    """netsh wlan show interfaces. ‏SSID ו-BSSID נשארים באנגלית בכל שפה."""
    out: dict = {"ssid": None, "bssid": None, "dbm": None, "channel": None, "linkMbps": None, "freq": None, "profile": None}
    seen_bssid = False
    for key, value in _pairs(text):
        if key == "SSID":
            out["ssid"] = value
        elif key.endswith("BSSID") and MAC.search(value):
            out["bssid"], seen_bssid = MAC.search(value)[0].lower(), True
        elif not seen_bssid:
            continue
        elif key.lower() == "rssi" and re.fullmatch(r"-\d+", value):
            out["dbm"] = int(value)
        elif m := re.fullmatch(r"(\d+)\s*%", value):
            if out["dbm"] is None:
                out["dbm"] = round(int(m[1]) / 2 - 100)
        elif re.fullmatch(r"\d+", value) and out["channel"] is None and int(value) <= 233:
            out["channel"] = int(value)
        elif re.fullmatch(r"\d+(\.\d+)?", value) and out["channel"] is not None and out["linkMbps"] is None:
            out["linkMbps"] = round(float(value))
    if not seen_bssid:
        return None
    out["band"] = _band(out["channel"])
    out["profile"] = out["ssid"]
    return out


def parse_networks(text: str) -> list[dict]:
    """netsh wlan show networks mode=bssid"""
    out: list[dict] = []
    ssid = ""
    for key, value in _pairs(text):
        if re.fullmatch(r"SSID \d+", key):
            ssid = value
        elif re.fullmatch(r"BSSID \d+", key) and MAC.search(value):
            out.append({"ssid": ssid, "bssid": MAC.search(value)[0].lower(), "dbm": -100, "channel": None, "band": None, "freq": None})
        elif not out:
            continue
        elif m := re.fullmatch(r"(\d+)\s*%", value):
            out[-1]["dbm"] = round(int(m[1]) / 2 - 100)
        elif re.fullmatch(r"\d+", value) and out[-1]["channel"] is None:
            out[-1]["channel"] = int(value)
            out[-1]["band"] = _band(int(value))
    return out


# ---------------------------------------------------------------- ממשק אחיד

_api: WlanApi | None = None


def _get_api() -> WlanApi:
    global _api
    if _api is None:
        _api = WlanApi()
    return _api


def current() -> dict | None:
    if not WINDOWS:
        return None
    try:
        return _get_api().current()
    except AccessDenied:
        raise
    except OSError:
        return parse_interfaces(run_netsh("wlan", "show", "interfaces"))


def wired() -> bool:
    try:
        return WINDOWS and _get_api().wired()
    except (OSError, AccessDenied):
        return False


def scan() -> list[dict]:
    if not WINDOWS:
        return []
    try:
        return _get_api().scan()
    except AccessDenied:
        raise
    except OSError:
        return parse_networks(run_netsh("wlan", "show", "networks", "mode=bssid"))
