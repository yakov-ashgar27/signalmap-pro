"""מדידות רשת: ICMP, MTU בנתיב ומהירות שרתי DNS."""

from __future__ import annotations

import ctypes
import os
import re
import socket
import statistics
import struct
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from ctypes import Structure, c_ubyte, c_ushort, c_void_p

WINDOWS = sys.platform == "win32"
DWORD = ctypes.c_uint32
IP_SUCCESS, IP_PACKET_TOO_BIG = 0, 11009
OK, LOST, TOO_BIG = "ok", "lost", "too_big"

RESOLVERS = {
    "1.1.1.1": "Cloudflare", "1.0.0.1": "Cloudflare", "8.8.8.8": "Google", "8.8.4.4": "Google", "9.9.9.9": "Quad9", "208.67.222.222": "OpenDNS",
}
PAIRS = {"1.1.1.1": "1.0.0.1", "8.8.8.8": "8.8.4.4", "9.9.9.9": "149.112.112.112", "208.67.222.222": "208.67.220.220"}


# ---------------------------------------------------------------- ICMP


class IpOptions(Structure):
    _fields_ = [("ttl", c_ubyte), ("tos", c_ubyte), ("flags", c_ubyte), ("size", c_ubyte), ("data", c_void_p)]


class EchoReply(Structure):
    _fields_ = [("address", DWORD), ("status", DWORD), ("rtt", DWORD), ("size", c_ushort), ("reserved", c_ushort), ("data", c_void_p), ("options", IpOptions)]


def _icmp_windows(ip: str, payload: int, timeout_ms: int, df: bool) -> tuple[str, float | None]:
    dll = ctypes.WinDLL("iphlpapi.dll", use_last_error=True)
    dll.IcmpCreateFile.restype = c_void_p
    dll.IcmpCloseHandle.argtypes = [c_void_p]
    dll.IcmpSendEcho.argtypes = [c_void_p, DWORD, c_void_p, c_ushort, c_void_p, c_void_p, DWORD, DWORD]
    dll.IcmpSendEcho.restype = DWORD
    handle = dll.IcmpCreateFile()
    if handle in (None, c_void_p(-1).value):
        raise OSError("IcmpCreateFile")
    try:
        data = ctypes.create_string_buffer(payload)
        size = ctypes.sizeof(EchoReply) + payload + 16
        reply = ctypes.create_string_buffer(size)
        options = IpOptions(ttl=128, flags=2 if df else 0)
        address = struct.unpack("=I", socket.inet_aton(ip))[0]
        t0 = time.perf_counter()
        n = dll.IcmpSendEcho(handle, address, data, payload, ctypes.byref(options), reply, size, timeout_ms)
        elapsed = (time.perf_counter() - t0) * 1000
        if not n:
            return (TOO_BIG if ctypes.get_last_error() == IP_PACKET_TOO_BIG else LOST), None
        echo = EchoReply.from_buffer(reply)
        if echo.status == IP_SUCCESS:
            # rtt של המערכת מעוגל למילישנייה; השעון המדויק עדיף כל עוד הוא סמוך אליו
            return OK, round(elapsed if abs(elapsed - echo.rtt) < 3 else echo.rtt, 1)
        return (TOO_BIG if echo.status == IP_PACKET_TOO_BIG else LOST), None
    finally:
        dll.IcmpCloseHandle(handle)


def _icmp_command(ip: str, payload: int, timeout_ms: int, df: bool) -> tuple[str, float | None]:
    """ping של המערכת (Linux/macOS, לפיתוח)."""
    cmd = ["ping", "-n", "-c", "1", "-W", str(max(1, round(timeout_ms / 1000))), "-s", str(payload)]
    if df:
        cmd += ["-M", "do"]
    r = subprocess.run([*cmd, ip], capture_output=True, text=True, timeout=timeout_ms / 1000 + 3, env={**os.environ, "LC_ALL": "C"})
    text = r.stdout + r.stderr
    if m := re.search(r"time[=<]([\d.]+)", text):
        return OK, float(m[1])
    return (TOO_BIG if re.search(r"too long|frag needed", text, re.I) else LOST), None


def icmp(ip: str, payload: int = 32, timeout_ms: int = 2000, df: bool = False) -> tuple[str, float | None]:
    return (_icmp_windows if WINDOWS else _icmp_command)(ip, payload, timeout_ms, df)


def tcp_ping(host: str, port: int = 443, timeout: float = 2.0) -> float | None:
    t0 = time.perf_counter()
    try:
        with socket.create_connection((host, port), timeout):
            return round((time.perf_counter() - t0) * 1000, 1)
    except OSError:
        return None


class Pinger:
    """ICMP, ומעבר ל-TCP רק אם הרשת חוסמת ICMP לחלוטין (לא בגלל חבילה בודדת שאבדה)."""

    def __init__(self):
        self.icmp_worked = False
        self.misses = 0
        self.use_tcp = False

    def ping(self, host: str) -> dict:
        if not self.use_tcp:
            try:
                state, ms = icmp(host)
            except (OSError, subprocess.SubprocessError):
                state, ms = LOST, None
            if state == OK:
                self.icmp_worked = True
                return {"ms": ms, "method": "ICMP"}
            self.misses += 1
            if self.icmp_worked or self.misses < 4 or tcp_ping(host) is None:
                return {"ms": None, "method": "ICMP"}
            self.use_tcp = True
        return {"ms": tcp_ping(host), "method": "TCP"}


# ---------------------------------------------------------------- MTU

HEADERS = 28  # IPv4 (20) + ICMP (8)


def path_mtu(host: str, send=icmp, low: int = 1200, high: int = 1500) -> int | None:
    """חיפוש בינארי של החבילה הגדולה ביותר שעוברת עם Don't Fragment.

    כל גודל נבדק עד שלוש פעמים, כדי שאובדן אקראי בקליטה חלשה לא ייראה כמו MTU נמוך.
    """

    def passes(mtu: int) -> bool:
        for _ in range(3):
            state, _ms = send(host, mtu - HEADERS, 1500, True)
            if state == OK:
                return True
            if state == TOO_BIG:
                return False
        return False

    if not passes(low):
        return None
    if passes(high):
        return high
    while high - low > 1:
        mid = (low + high) // 2
        if passes(mid):
            low = mid
        else:
            high = mid
    return low


# ---------------------------------------------------------------- DNS


def build_query(name: str, ident: int) -> bytes:
    labels = b"".join(bytes([len(p)]) + p.encode("ascii") for p in name.split("."))
    return struct.pack(">HHHHHH", ident, 0x0100, 1, 0, 0, 0) + labels + b"\0" + struct.pack(">HH", 1, 1)


def dns_time(server: str, name: str, timeout: float = 1.5, port: int = 53) -> float | None:
    ident = int.from_bytes(os.urandom(2), "big")
    family = socket.AF_INET6 if ":" in server else socket.AF_INET
    with socket.socket(family, socket.SOCK_DGRAM) as s:
        s.settimeout(timeout)
        t0 = time.perf_counter()
        try:
            s.connect((server, port))
            s.send(build_query(name, ident))
            while True:
                data = s.recv(2048)
                if len(data) >= 12 and data[:2] == ident.to_bytes(2, "big") and data[2] & 0x80:
                    return (time.perf_counter() - t0) * 1000 if data[3] & 0x0F in (0, 3) else None
        except OSError:
            return None


NAMES = ["www.google.com", "www.wikipedia.org", "www.cloudflare.com", "www.ynet.co.il", "www.whatsapp.com"]


def dns_benchmark(current: list[str], port: int = 53) -> list[dict]:
    servers = list(dict.fromkeys([*current, "1.1.1.1", "8.8.8.8", "9.9.9.9", "208.67.222.222"]))

    def probe(server: str) -> dict:
        times = [dns_time(server, n, port=port) for n in NAMES]
        ok = [t for t in times if t is not None]
        return {
            "server": server, "name": RESOLVERS.get(server, "השרת של הרשת"), "current": server in current,
            "ms": round(statistics.median(ok), 1) if ok else None, "loss": round(100 * (len(times) - len(ok)) / len(times)),
        }

    with ThreadPoolExecutor(8) as pool:
        rows = list(pool.map(probe, servers))
    return sorted(rows, key=lambda r: (r["ms"] is None, r["ms"] or 0))
