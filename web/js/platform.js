/**
 * שכבת הפלטפורמה: ממשק אחיד מעל שלושה מקורות נתונים.
 *   android - תוסף Kotlin (TelephonyManager / WifiManager / VpnService)
 *   desktop - שירות FastAPI מקומי (Wlan API / ICMP / netsh)
 *   browser - PWA: זמן תגובה ברשת בלבד; הדפדפן אינו חושף dBm, ולכן הערך נשאר null.
 */

const PROBE_URL = 'https://www.gstatic.com/generate_204';

const localStore = {
  key: 'signalmap.maps.v1',
  read() {
    try { return JSON.parse(localStorage.getItem(this.key)) || {}; } catch { return this.memory || {}; }
  },
  write(all) {
    this.memory = all;
    try { localStorage.setItem(this.key, JSON.stringify(all)); return true; } catch { return false; }
  },
  async list() { return Object.values(this.read()).sort((a, b) => b.updated - a.updated); },
  async save(map) { const all = this.read(); all[map.id] = map; if (!this.write(all)) throw new Error('אין מקום פנוי לשמירה בדפדפן'); },
  async remove(id) { const all = this.read(); delete all[id]; this.write(all); },
};

function browserDownload(name, blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

class BrowserPlatform {
  name = 'browser';
  label = 'דפדפן';
  caps = { signal: false, scan: false, dns: false, mtu: false, applyDns: false, applyMtu: false, shield: null, downloads: false, metered: false };
  store = localStore;
  async init() {}
  async snapshot() {
    const c = navigator.connection;
    const t = c?.type;
    return { transport: !navigator.onLine ? 'none' : t === 'wifi' || t === 'cellular' || t === 'ethernet' ? t : 'unknown', wifi: null, cell: null };
  }
  async ping(_host, timeout = 2500) {
    const t0 = performance.now();
    try {
      await fetch(`${PROBE_URL}?${Math.random()}`, { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(timeout) });
      return { ms: Math.round((performance.now() - t0) * 10) / 10, method: 'HTTP' };
    } catch { return { ms: null, method: 'HTTP' }; }
  }
  async exportFile(name, blob) { browserDownload(name, blob); return true; }
}

class DesktopPlatform {
  name = 'desktop';
  label = 'Windows';
  caps = { signal: true, scan: true, dns: true, mtu: true, applyDns: true, applyMtu: true, shield: 'proxy', downloads: true, metered: true };
  constructor(token) {
    this.token = token;
    this.store = {
      list: () => this.api('maps'),
      save: (map) => this.api(`maps/${map.id}`, map, 'PUT'),
      remove: (id) => this.api(`maps/${id}`, undefined, 'DELETE'),
    };
  }
  async api(path, body, method = body === undefined ? 'GET' : 'POST') {
    const r = await fetch(`/api/${path}`, {
      method,
      headers: { 'X-Token': this.token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(typeof data.detail === 'string' ? data.detail : `שגיאת שירות ${r.status}`);
    return data;
  }
  async init() {
    const info = await this.api('health');
    if (!info.windows) {
      this.label = 'שירות מקומי';
      Object.assign(this.caps, { signal: false, scan: false, applyDns: false, applyMtu: false, shield: null, metered: false });
    }
  }
  snapshot() { return this.api('snapshot'); }
  ping(host) { return this.api('ping', { host }); }
  scan() { return this.api('scan'); }
  dns() { return this.api('dns'); }
  mtu(host) { return this.api('mtu', { host }); }
  applyDns(server) { return this.api('apply/dns', { server }); }
  applyMtu(mtu) { return this.api('apply/mtu', { mtu }); }
  changes() { return this.api('changes'); }
  revert() { return this.api('revert', {}); }
  setMetered(on) { return this.api('metered', { on }); }
  shieldStatus() { return this.api('shield'); }
  shieldSet(on, domains, _server) { return this.api('shield', { on, domains }); }
  downloads() { return this.api('downloads'); }
  addDownload(url) { return this.api('downloads', { url }); }
  removeDownload(id) { return this.api(`downloads/${id}`, undefined, 'DELETE'); }
  retryDownload(id) { return this.api(`downloads/${id}/retry`, {}); }
  async openSettings(panel) { return this.api('settings', { panel }); }
  updateStatus() { return this.api('update'); }
  updateCheck() { return this.api('update/check', {}); }
  updateInstall() { return this.api('update/install', {}); }
  updateAuto(on) { return this.api('update/auto', { on }); }
  async exportFile(name, blob) { browserDownload(name, blob); return true; }
}

class AndroidPlatform {
  name = 'android';
  label = 'אנדרואיד';
  caps = { signal: true, scan: true, dns: true, mtu: true, applyDns: false, applyMtu: false, shield: 'vpn', downloads: true, metered: false };
  store = localStore;
  call(method, options = {}) { return window.Capacitor.nativePromise('SignalBridge', method, options); }
  async init() { await this.call('askPermissions').catch(() => {}); }
  askPermissions() { return this.call('askPermissions'); }
  snapshot() { return this.call('snapshot'); }
  // הגשר של אנדרואיד משמיט שדות ריקים, ולכן חבילה שאבדה מגיעה בלי ms
  async ping(host) { const r = await this.call('ping', { host, timeout: 2 }); return { ...r, ms: r.ms ?? null }; }
  async scan() { return (await this.call('scan')).networks; }
  async dns() { return (await this.call('dns')).servers; }
  mtu(host) { return this.call('mtu', { host }); }
  shieldStatus() { return this.call('shieldStatus'); }
  shieldSet(on, domains, server) { return this.call(on ? 'shieldStart' : 'shieldStop', { domains, server }); }
  async downloads() { return (await this.call('downloads')).items; }
  addDownload(url) { return this.call('addDownload', { url }); }
  removeDownload(id) { return this.call('removeDownload', { id: String(id) }); }
  openSettings(panel) { return this.call('openSettings', { panel }); }
  monitorStart() { return this.call('monitorStart'); }
  monitorStop() { return this.call('monitorStop'); }
  async monitorLog(since) {
    const r = await this.call('monitorLog', { since });
    return { on: r.on, points: r.points.map((p) => ({ dbm: null, id: null, band: null, sinr: null, ms: null, ...p, on: p.on ?? null })) };
  }
  updateStatus() { return this.call('updateStatus'); }
  updateCheck() { return this.call('updateCheck'); }
  updateInstall() { return this.call('updateInstall'); }
  updateAuto(on) { return this.call('updateAuto', { on }); }
  async exportFile(name, blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return (await this.call('exportFile', { name, mime: blob.type || 'application/octet-stream', data: btoa(bin) })).saved;
  }
}

/** הדמיה: חדר וירטואלי עם נתב אחד. כל הנתונים מחושבים, והממשק מציין זאת. */
class DemoPlatform {
  name = 'demo';
  label = 'הדמיה';
  caps = { signal: true, scan: true, dns: true, mtu: true, applyDns: false, applyMtu: false, shield: 'vpn', downloads: false, metered: false };
  position = { x: 1.2, y: 3.8 };
  source = { x: 5.1, y: 0.9 };
  shield = { on: false, requests: 0, blocked: 0, retries: 0, rescued: 0, stale: 0 };
  saved = new Map();
  store = {
    list: async () => [...this.saved.values()].sort((a, b) => b.updated - a.updated),
    save: async (m) => { this.saved.set(m.id, structuredClone(m)); },
    remove: async (id) => { this.saved.delete(id); },
  };
  async init() {}
  heading = () => (performance.now() / 45) % 360;
  power() {
    const { x, y } = this.position;
    const facing = this.spinning?.() ? 5 * Math.cos(((this.heading() - 62) * Math.PI) / 180) : 0;
    return -47 - 28 * Math.log10(Math.max(0.5, Math.hypot(x - this.source.x, y - this.source.y))) - (x < 2.8 && y > 2.4 ? 7 : 0) + facing + (Math.random() - 0.5) * 2;
  }
  async snapshot() {
    return { transport: 'wifi', permission: true, location: true, cell: null, wifi: { ssid: 'Demo', bssid: '02:00:00:00:00:01', dbm: Math.round(this.power()), freq: 5220, band: '5', channel: 44, linkMbps: 173 } };
  }
  async ping() {
    const bad = Math.max(0, (-this.power() - 60) / 25);
    return { ms: Math.random() < bad * 0.12 ? null : Math.round(18 + 90 * bad * bad + Math.random() * (4 + 40 * bad)), method: 'הדמיה' };
  }
  async scan() {
    const n = (ssid, bssid, dbm, band, channel) => ({ ssid, bssid, dbm, band, channel });
    return [n('Demo', '02:00:00:00:00:02', -57, '2.4', 6), n('Neighbor 1', 'a', -52, '5', 44), n('Neighbor 2', 'b', -61, '5', 44), n('Neighbor 3', 'c', -58, '2.4', 1), n('Neighbor 4', 'd', -66, '2.4', 6)];
  }
  async dns() {
    return [{ server: '1.1.1.1', name: 'Cloudflare', ms: 12, loss: 0 }, { server: '8.8.8.8', name: 'Google', ms: 19, loss: 0 }, { server: '192.168.1.1', name: 'השרת של הרשת', ms: 74, loss: 20, current: true }];
  }
  async mtu() { return { path: 1452, current: 1500 }; }
  async shieldStatus() {
    if (this.shield.on) { this.shield.requests += 7; this.shield.blocked += 2; }
    return { ...this.shield };
  }
  async shieldSet(on) { this.shield.on = on; return { ...this.shield }; }
  async openSettings() { throw new Error('בהדמיה אין הגדרות מכשיר לפתוח'); }
  async exportFile(name, blob) { browserDownload(name, blob); return true; }
}

export async function detectPlatform() {
  if (window.SIGNALMAP_DEMO || location.hash === '#demo') return new DemoPlatform();
  let p;
  const cap = window.Capacitor;
  if (cap?.isNativePlatform?.() && cap.getPlatform() === 'android') {
    p = new AndroidPlatform();
  } else {
    // המשגר ל-Windows פותח את הדף עם אסימון בחלק ה-hash; הוא לא נשלח לרשת.
    let token = new URLSearchParams(location.hash.slice(1)).get('t');
    try {
      if (token) { sessionStorage.setItem('t', token); history.replaceState(null, '', location.pathname); } else token = sessionStorage.getItem('t');
    } catch { /* אחסון חסום: האסימון נשאר בזיכרון */ }
    p = token ? new DesktopPlatform(token) : new BrowserPlatform();
  }
  try {
    await p.init();
  } catch {
    if (p.name === 'desktop') { p = new BrowserPlatform(); await p.init(); }
  }
  return p;
}

/** הערכת רוחב פס בהורדה מדורגת: מתחילה ב-100KB וגדלה רק אם החיבור מהיר. */
export async function measureBandwidth(onStep = () => {}) {
  let result = null;
  let used = 0;
  for (const bytes of [100_000, 1_000_000, 5_000_000]) {
    onStep(bytes);
    const r = await fetch(`https://speed.cloudflare.com/__down?bytes=${bytes}`, { cache: 'no-store', signal: AbortSignal.timeout(25000) });
    if (!r.ok) throw new Error(`שרת המדידה החזיר ${r.status}`);
    const reader = r.body.getReader();
    const first = await reader.read();
    const t0 = performance.now();
    used += first.value?.length || 0;
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
    }
    used += got;
    const sec = (performance.now() - t0) / 1000;
    if (got > 0 && sec > 0) result = { mbps: (got * 8) / sec / 1e6, used };
    if (sec > 1.2) break;
  }
  if (!result) throw new Error('לא התקבלו מספיק נתונים למדידה');
  return { ...result, used };
}
