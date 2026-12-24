"""שינויי מערכת ב-Windows: DNS, MTU, רשת מדודה ופרוקסי. כל שינוי נרשם וניתן לביטול."""

from __future__ import annotations

import base64
import ctypes
import ipaddress
import json
import subprocess
import sys

from . import netprobe
from .paths import data_dir

WINDOWS = sys.platform == "win32"
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


class UserError(Exception):
    """שגיאה שמוצגת למשתמש כלשונה."""


# ---------------------------------------------------------------- יומן שינויים


class State:
    """ערכים קודמים לשחזור, בקובץ JSON קטן (שורד גם קריסה)."""

    def __init__(self, path=None):
        self.path = path or data_dir() / "changes.json"

    def read(self) -> dict:
        try:
            return json.loads(self.path.read_text("utf-8"))
        except (OSError, ValueError):
            return {}

    def put(self, key: str, value) -> None:
        data = self.read()
        if value is None:
            data.pop(key, None)
        else:
            data[key] = value
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False), "utf-8")
        tmp.replace(self.path)


# ---------------------------------------------------------------- PowerShell


def _encoded(script: str) -> str:
    return base64.b64encode(script.encode("utf-16-le")).decode()


def powershell(script: str, timeout: int = 20) -> str:
    script = "$ProgressPreference='SilentlyContinue';$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.Encoding]::UTF8;" + script
    r = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-EncodedCommand", _encoded(script)],
                       capture_output=True, encoding="utf-8", errors="replace", timeout=timeout, creationflags=NO_WINDOW)
    if r.returncode:
        raise UserError("הפקודה ל-Windows נכשלה")
    return r.stdout.strip()


def elevated(script: str) -> None:
    """מריץ סקריפט עם הרשאת מנהל. Windows מציג את חלון האישור (UAC) למשתמש."""
    inner = _encoded("$ErrorActionPreference='Stop';try{" + script + ";exit 0}catch{exit 1}")
    outer = (
        "try{$p=Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -PassThru "
        f"-ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','{inner}';'code='+$p.ExitCode}}catch{{'denied'}}"
    )
    out = powershell(outer, timeout=180)
    if "denied" in out:
        raise UserError("האישור של Windows נדחה, ולכן דבר לא השתנה")
    if "code=0" not in out:
        raise UserError("Windows לא הצליח להחיל את השינוי")


ROUTE = (
    "$r=Get-NetRoute -DestinationPrefix '0.0.0.0/0'|Sort-Object {$_.RouteMetric+(Get-NetIPInterface -InterfaceIndex $_.InterfaceIndex -AddressFamily IPv4).InterfaceMetric}|"
    "Select-Object -First 1;$i=$r.InterfaceIndex;$a=Get-NetAdapter -InterfaceIndex $i;"
    "$k='HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters\\Interfaces\\'+$a.InterfaceGuid;"
    "[pscustomobject]@{index=$i;name=$a.Name;medium=[string]$a.PhysicalMediaType;"
    "mtu=(Get-NetIPInterface -InterfaceIndex $i -AddressFamily IPv4).NlMtu;"
    "dns=@((Get-DnsClientServerAddress -InterfaceIndex $i -AddressFamily IPv4).ServerAddresses);"
    "static=[string](Get-ItemProperty $k).NameServer}|ConvertTo-Json -Compress"
)


def active_interface() -> dict:
    """הממשק שדרכו יוצאת התעבורה: אינדקס, MTU, שרתי DNS, והאם הוגדרו ידנית."""
    if not WINDOWS:
        servers = []
        try:
            with open("/etc/resolv.conf", encoding="utf-8") as f:
                servers = [line.split()[1] for line in f if line.startswith("nameserver")]
        except OSError:
            pass
        return {"index": 0, "name": "", "mtu": None, "dns": servers, "static": ""}
    try:
        info = json.loads(powershell(ROUTE))
    except (ValueError, subprocess.SubprocessError, UserError) as e:
        raise UserError("אין כרגע חיבור פעיל לאינטרנט") from e
    if isinstance(info.get("dns"), str):
        info["dns"] = [info["dns"]]
    info["dns"] = info.get("dns") or []
    return info


def _servers(text: str) -> list[str]:
    out = []
    for part in text.replace(",", " ").split():
        try:
            out.append(str(ipaddress.ip_address(part)))
        except ValueError:
            pass
    return out


def dns_script(index: int, servers: list[str]) -> str:
    index = int(index)
    if not servers:
        return f"Set-DnsClientServerAddress -InterfaceIndex {index} -ResetServerAddresses;Clear-DnsClientCache"
    joined = ",".join(f"'{ipaddress.ip_address(s)}'" for s in servers)
    return f"Set-DnsClientServerAddress -InterfaceIndex {index} -ServerAddresses {joined};Clear-DnsClientCache"


def mtu_script(index: int, mtu: int) -> str:
    # store=active: השינוי נמחק באתחול, ולכן ערך לא מוצלח אינו נשאר.
    return f"netsh interface ipv4 set subinterface {int(index)} mtu={int(mtu)} store=active;if($LASTEXITCODE){{throw 'netsh'}}"


def apply_dns(server: str, state: State) -> None:
    if server not in netprobe.PAIRS:
        raise UserError("שרת DNS לא מוכר")
    info = active_interface()
    elevated(dns_script(info["index"], [server, netprobe.PAIRS[server]]))
    if "dns" not in state.read():
        state.put("dns", {"index": info["index"], "servers": _servers(info.get("static") or "")})


def apply_mtu(mtu: int, state: State) -> None:
    if not 1280 <= mtu <= 1500:
        raise UserError("MTU חייב להיות בין 1280 ל-1500")
    info = active_interface()
    elevated(mtu_script(info["index"], mtu))
    if "mtu" not in state.read():
        state.put("mtu", {"index": info["index"], "mtu": info["mtu"]})


def revert(state: State) -> None:
    data = state.read()
    script = []
    if d := data.get("dns"):
        script.append(dns_script(d["index"], d["servers"]))
    if m := data.get("mtu"):
        script.append(mtu_script(m["index"], m["mtu"]))
    if script:
        elevated(";".join(script))
        state.put("dns", None)
        state.put("mtu", None)


def set_metered(profile: str, on: bool) -> None:
    r = subprocess.run(["netsh", "wlan", "set", "profileparameter", f"name={profile}", f"cost={'Fixed' if on else 'Unrestricted'}"],
                       capture_output=True, creationflags=NO_WINDOW, timeout=10)
    if r.returncode:
        raise UserError("Windows לא אפשר לשנות את הרשת הזו. אפשר לעשות זאת בהגדרות > רשת ואינטרנט > Wi-Fi")


SETTINGS = {"wifi": "ms-settings:network-wifi", "location": "ms-settings:privacy-location", "cell": "ms-settings:network-cellular",
            "updates": "https://github.com/yakov-ashgar27/signalmap-pro/releases/latest"}


def open_settings(panel: str) -> None:
    if WINDOWS and panel in SETTINGS:
        import os

        os.startfile(SETTINGS[panel])


# ---------------------------------------------------------------- פרוקסי מערכת

INTERNET = r"Software\Microsoft\Windows\CurrentVersion\Internet Settings"


def _refresh_proxy() -> None:
    wininet = ctypes.WinDLL("wininet.dll")
    for option in (39, 37):  # SETTINGS_CHANGED, REFRESH
        wininet.InternetSetOptionW(None, option, None, 0)


def proxy_on(port: int, state: State) -> None:
    import winreg

    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, INTERNET, 0, winreg.KEY_READ | winreg.KEY_WRITE) as key:

        def get(name, default):
            try:
                return winreg.QueryValueEx(key, name)[0]
            except FileNotFoundError:
                return default

        if "proxy" not in state.read():
            if get("ProxyEnable", 0) or get("AutoConfigURL", ""):
                raise UserError("כבר מוגדר פרוקסי במחשב הזה (למשל של מקום העבודה), ולכן המגן לא יחליף אותו")
            state.put("proxy", {"server": get("ProxyServer", ""), "override": get("ProxyOverride", "")})
        winreg.SetValueEx(key, "ProxyServer", 0, winreg.REG_SZ, f"127.0.0.1:{port}")
        winreg.SetValueEx(key, "ProxyOverride", 0, winreg.REG_SZ, "localhost;127.*;10.*;172.16.*;192.168.*;<local>")
        winreg.SetValueEx(key, "ProxyEnable", 0, winreg.REG_DWORD, 1)
    _refresh_proxy()


def proxy_off(state: State) -> None:
    """מחזיר את הגדרת הפרוקסי הקודמת. נקרא גם בהפעלה, למקרה שהתוכנה נסגרה בפתאומיות."""
    old = state.read().get("proxy")
    if not WINDOWS or old is None:
        return
    import winreg

    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, INTERNET, 0, winreg.KEY_WRITE) as key:
        winreg.SetValueEx(key, "ProxyEnable", 0, winreg.REG_DWORD, 0)
        for name, value in (("ProxyServer", old["server"]), ("ProxyOverride", old["override"])):
            if value:
                winreg.SetValueEx(key, name, 0, winreg.REG_SZ, value)
            else:
                try:
                    winreg.DeleteValue(key, name)
                except FileNotFoundError:
                    pass
    state.put("proxy", None)
    _refresh_proxy()
