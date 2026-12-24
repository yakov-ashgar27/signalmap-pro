import asyncio
import ctypes
import os
import socket
import struct
import threading

import pytest
from fastapi.testclient import TestClient

from signalmap import netprobe, system, wifi
from signalmap.downloads import Downloads, safe_name
from signalmap.server import create_app
from signalmap.shield import Shield
from signalmap.store import Store
from signalmap.updater import Updater, version_code

HEBREW_NETSH = """
קיים 1 ממשק במערכת:

    שם                   : Wi-Fi
    תיאור            : Intel(R) Wi-Fi 6 AX201 160MHz
    GUID                   : 11111111-2222-3333-4444-555555555555
    כתובת פיזית       : a0:b1:c2:d3:e4:f5
    מצב                  : מחובר
    SSID                   : הבית שלי
    BSSID                  : 10:20:30:40:50:60
    סוג רשת           : תשתית
    סוג רדיו             : 802.11ax
    אימות         : WPA2-Personal
    ערוץ                : 44
    קצב קליטה (Mbps)  : 866.7
    קצב שידור (Mbps) : 780
    אות                 : 64%
    פרופיל                : הבית שלי
"""

NETWORKS = """
SSID 1 : Home
    Network type            : Infrastructure
    BSSID 1                 : 10:20:30:40:50:60
         Signal             : 90%
         Radio type         : 802.11ax
         Channel            : 44
         Basic rates (Mbps) : 6 12 24
    BSSID 2                 : 10:20:30:40:50:61
         Signal             : 50%
         Channel            : 6
SSID 2 :
    BSSID 1                 : aa:20:30:40:50:60
         Signal             : 20%
         Channel            : 11
"""


def test_windows_struct_layout():
    # הגדלים מתוך wlanapi.h ו-iphlpapi.h ב-64 סיביות
    assert ctypes.sizeof(wifi.InterfaceInfo) == 532
    assert ctypes.sizeof(wifi.BssEntry) == 360
    assert wifi.BssEntry.rssi.offset == 56 and wifi.BssEntry.khz.offset == 92
    assert ctypes.sizeof(wifi.Association) == 68
    assert ctypes.sizeof(wifi.Connection) == 604
    assert ctypes.sizeof(wifi.IfRow) == 860
    assert ctypes.sizeof(netprobe.EchoReply) == 40


def test_netsh_hebrew():
    r = wifi.parse_interfaces(HEBREW_NETSH)
    assert (r["ssid"], r["bssid"], r["dbm"], r["channel"], r["band"], r["linkMbps"]) == ("הבית שלי", "10:20:30:40:50:60", -68, 44, "5", 867)
    assert wifi.parse_interfaces("State : disconnected") is None


def test_netsh_networks():
    r = wifi.parse_networks(NETWORKS)
    assert [(n["ssid"], n["channel"], n["dbm"], n["band"]) for n in r] == [("Home", 44, -55, "5"), ("Home", 6, -75, "2.4"), ("", 11, -90, "2.4")]


@pytest.mark.parametrize("mhz,expected", [(2412, ("2.4", 1)), (2472, ("2.4", 13)), (2484, ("2.4", 14)), (5180, ("5", 36)), (5825, ("5", 165)), (5955, ("6", 1)), (900, (None, None))])
def test_channel(mhz, expected):
    assert wifi.channel_of(mhz) == expected


def test_mtu_search_survives_random_loss():
    calls = {"n": 0}

    def fake(_host, payload, _timeout, _df):
        calls["n"] += 1
        if payload + 28 > 1412:
            return netprobe.TOO_BIG, None
        return (netprobe.LOST, None) if calls["n"] % 3 == 0 else (netprobe.OK, 10.0)

    assert netprobe.path_mtu("x", fake) == 1412
    assert netprobe.path_mtu("x", lambda *_: (netprobe.LOST, None)) is None
    assert netprobe.path_mtu("x", lambda *_: (netprobe.OK, 1.0)) == 1500


def test_dns_timing_against_local_server():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.bind(("127.0.0.1", 0))

    def serve():
        data, peer = s.recvfrom(512)
        s.sendto(b"zz" + data[2:], peer)  # תשובה מזויפת עם מזהה שגוי: חייבת להידחות
        s.sendto(data[:2] + struct.pack(">H", 0x8180) + data[4:], peer)

    threading.Thread(target=serve, daemon=True).start()
    assert netprobe.dns_time("127.0.0.1", "example.com", port=s.getsockname()[1]) < 1500
    s.close()


def test_scripts_reject_injection(tmp_path):
    with pytest.raises(ValueError):
        system.dns_script(3, ["1.1.1.1';calc;'"])
    state = system.State(tmp_path / "s.json")
    with pytest.raises(system.UserError):
        system.apply_dns("6.6.6.6", state)
    with pytest.raises(system.UserError):
        system.apply_mtu(500, state)
    assert "ResetServerAddresses" in system.dns_script(3, [])


def test_apply_then_revert_restores_original(tmp_path, monkeypatch):
    ran = []
    monkeypatch.setattr(system, "elevated", ran.append)
    monkeypatch.setattr(system, "active_interface", lambda: {"index": 7, "mtu": 1500, "static": "10.0.0.1,10.0.0.2", "dns": []})
    state = system.State(tmp_path / "s.json")
    system.apply_dns("1.1.1.1", state)
    system.apply_dns("8.8.8.8", state)  # שינוי שני לא דורס את הערך המקורי
    system.apply_mtu(1280, state)
    system.revert(state)
    assert "'10.0.0.1','10.0.0.2'" in ran[-1] and "mtu=1500" in ran[-1]
    assert state.read() == {}


def test_api_security_and_maps():
    app = create_app("secret")
    with TestClient(app, base_url="http://127.0.0.1") as c:
        assert c.get("/api/health").status_code == 403
        assert c.get("/api/health", headers={"X-Token": "secret", "Host": "evil.example"}).status_code == 403
        c.headers["X-Token"] = "secret"
        assert c.get("/api/health").json()["version"]
        assert "SignalMap" in c.get("/").text
        m = {"id": "abc", "name": "סלון", "updated": 5, "samples": []}
        assert c.put("/api/maps/abc", json=m).status_code == 200
        assert c.put("/api/maps/other", json=m).status_code == 422
        assert c.get("/api/maps").json() == [m]
        c.delete("/api/maps/abc")
        assert c.get("/api/maps").json() == []
        assert c.post("/api/ping", json={"host": "-c 1; ls"}).status_code == 422
        assert c.post("/api/downloads", json={"url": "file:///etc/passwd"}).status_code == 422


async def _http_server(handler):
    server = await asyncio.start_server(handler, "127.0.0.1", 0)
    return server, server.sockets[0].getsockname()[1]


def test_shield_blocks_forwards_and_retries(monkeypatch):
    async def run():
        async def web(r, w):
            head = await r.readuntil(b"\r\n\r\n")
            body = head.split(b"\r\n")[0]
            w.write(b"HTTP/1.1 200 OK\r\nContent-Length: %d\r\n\r\n" % len(body) + body)
            await w.drain()
            w.close()

        async def ask(port, data):
            r, w = await asyncio.open_connection("127.0.0.1", port)
            w.write(data)
            out = await asyncio.wait_for(r.read(), 10)
            w.close()
            return out

        server, port = await _http_server(web)
        s = Shield()
        p = await s.start(["ads.test"])
        assert b"403" in await ask(p, b"CONNECT x.ads.test:443 HTTP/1.1\r\n\r\n")
        assert not s.is_blocked("notads.test") and s.is_blocked("ADS.test.")
        out = await ask(p, f"GET http://127.0.0.1:{port}/a?b=1 HTTP/1.1\r\nHost: x\r\nProxy-Connection: keep-alive\r\n\r\n".encode())
        assert out.endswith(b"GET /a?b=1 HTTP/1.1")

        r, w = await asyncio.open_connection("127.0.0.1", p)
        w.write(f"CONNECT 127.0.0.1:{port} HTTP/1.1\r\n\r\n".encode())
        assert b"200" in await r.readuntil(b"\r\n\r\n")
        w.write(b"GET /tunnel HTTP/1.1\r\n\r\n")
        assert (await r.read()).endswith(b"GET /tunnel HTTP/1.1")

        # שני ניסיונות חיבור ראשונים נכשלים, והשלישי מצליח
        real, fails = asyncio.open_connection, [1, 1]

        async def flaky(host, target):
            if fails:
                fails.pop()
                raise ConnectionRefusedError
            return await real(host, target)

        client = await real("127.0.0.1", p)
        monkeypatch.setattr(asyncio, "open_connection", flaky)
        client[1].write(f"GET http://127.0.0.1:{port}/ HTTP/1.1\r\n\r\n".encode())
        assert b"200 OK" in await asyncio.wait_for(client[0].read(), 10)
        client[1].close()
        assert s.stats["retries"] == 2
        assert s.stats["rescued"] == 1 and s.stats["blocked"] == 1
        await s.stop()
        server.close()

    asyncio.run(run())


def test_download_resumes_after_cut(tmp_path):
    body = os.urandom(300_000)
    ranges = []

    async def run():
        async def flaky(r, w):
            head = (await r.readuntil(b"\r\n\r\n")).decode().lower()
            start = int(head.split("range: bytes=")[1].split("-")[0]) if "range: bytes=" in head else 0
            ranges.append(start)
            status = f"206 Partial\r\nContent-Range: bytes {start}-{len(body) - 1}/{len(body)}" if start else "200 OK"
            w.write(f"HTTP/1.1 {status}\r\nETag: \"v1\"\r\nContent-Length: {len(body) - start}\r\n\r\n".encode())
            w.write(body[start : start + 120_000])  # נקטע באמצע
            await w.drain()
            w.close()

        server, port = await _http_server(flaky)
        store = Store(tmp_path / "t.db")
        folder = tmp_path / "out"
        folder.mkdir()
        q = Downloads(store, folder, base_delay=0.01)
        d = q.add(f"http://127.0.0.1:{port}/file.bin")
        await asyncio.wait_for(q.tasks[d["id"]], 10)
        assert d["state"] == "done", d
        assert (folder / "file.bin").read_bytes() == body
        assert ranges[0] == 0 and all(b > a for a, b in zip(ranges, ranges[1:]))
        await q.close()
        server.close()

    asyncio.run(run())


def test_safe_names():
    assert safe_name("http://x/a/..%2f..%2fevil.exe") == "_.._evil.exe"
    assert safe_name("http://x/") == "download.bin"
    assert safe_name("http://x/CON.txt") == "download_CON.txt"


def _update_server(payload, sha=None):
    import hashlib
    import json
    from http.server import BaseHTTPRequestHandler, HTTPServer

    class H(BaseHTTPRequestHandler):
        def do_GET(self):
            base = f"http://127.0.0.1:{self.server.server_port}/"
            info = {"version": "99.0.0", "versionCode": 990000, "windows": {"url": base + "setup.exe", "size": len(payload), "sha256": sha or hashlib.sha256(payload).hexdigest()}}
            body = payload if self.path.endswith(".exe") else json.dumps(info).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass

    s = HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    return s, f"http://127.0.0.1:{s.server_port}/"


def test_update_download_verify_and_launch(tmp_path, monkeypatch):
    ran = []
    monkeypatch.setattr("signalmap.updater.subprocess.Popen", lambda args, **_: ran.append(args))
    s, base = _update_server(b"x" * 100_000)
    u = Updater(tmp_path / "u", base + "update.json", base, installed=True)
    assert u.auto and not u.launch(False)
    u.check()
    assert u.state == "ready" and u.file.read_bytes() == b"x" * 100_000
    assert u.launch(relaunch=True) and "/RELAUNCH=1" in ran[0] and "/VERYSILENT" in ran[0]
    portable = Updater(tmp_path / "p", base + "update.json", base, installed=False)
    portable.check()
    assert portable.state == "manual" and not portable.launch(False)
    s.shutdown()


def test_update_rejects_bad_hash_and_foreign_url(tmp_path):
    s, base = _update_server(b"evil", sha="0" * 64)
    u = Updater(tmp_path / "u", base + "update.json", base, installed=True)
    u.check()
    assert u.state == "failed" and not list((tmp_path / "u").iterdir())
    u = Updater(tmp_path / "v", base + "update.json", "https://github.com/x/", installed=True)
    u.check()
    assert u.state == "failed" and not u.launch(False)
    s.shutdown()


def test_version_code_order():
    assert version_code("1.2.0") > version_code("1.1.99") and version_code("2.0.0") > version_code("1.99.99")
