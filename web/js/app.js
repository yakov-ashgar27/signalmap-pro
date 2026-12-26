import { $, $$, h, ltr, toast, busy, lineChart } from './ui.js';
import { LUT, DIFF_LUT, colorAt, distributeWalk } from './heatmap.js';
import { qualityScore, signalScore, pingStats, median, grade, rangeOf } from './score.js';
import { advise, channelLoad } from './advice.js';
import { isOnline, diagnoseOutage } from './outage.js';
import { detectPlatform, measureBandwidth } from './platform.js';
import { summarize, verdict, mapDoubt, mergeSample } from './timeline.js';
import { MapView } from './mapview.js';
import { demoMap } from './demo.js';
import { Terrain } from './terrain.js';
import { Finder } from './finder.js';

const PING_HOST = '1.1.1.1';
const TICK = 1000;
const KIND_NAME = { wifi: 'Wi-Fi', LTE: 'LTE', NR: '5G NR', WCDMA: '3G', TDSCDMA: '3G', GSM: '2G' };

const S = {
  platform: null,
  source: 'auto',
  history: [], // {t, kind, dbm, ms, id, band}
  log: [], // ציר הזמן: רשומה בכל כמה שניות, עד 8 שעות
  monitor: false,
  live: {},
  map: null,
  mode: 'point',
  sampling: false,
  picked: null,
  scan: null, dns: null, mtu: null, changes: null,
  shield: { on: false },
  cats: { ads: true, telemetry: true, updates: false },
  blocklist: null,
};
let view;
let terrain;
let finder;
let flat = true;

const fmt = (v, d = 0) => (v == null ? '–' : Number(v).toFixed(d));
const metres = (p) => `${p.x.toFixed(1)} מ׳ מהקיר השמאלי, ${(S.map.h - p.y).toFixed(1)} מ׳ מהקיר התחתון`;
const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');

// ------------------------------------------------------------------ מדידה חיה

function readSnapshot(snap) {
  const onWifi = snap.transport === 'wifi';
  const onCell = snap.transport === 'cellular';
  const src = S.source === 'auto' ? (onWifi ? 'wifi' : onCell || snap.cell ? 'cell' : 'wifi') : S.source;
  const r = src === 'wifi' ? snap.wifi : snap.cell;
  return {
    src,
    kind: src === 'wifi' ? 'wifi' : r?.type || 'LTE',
    dbm: r?.dbm ?? null,
    sinr: r?.sinr ?? null,
    id: (src === 'wifi' ? r?.bssid : r?.cellId ?? r?.pci) ?? null,
    band: r?.band ?? null,
    // ה-Ping עובר תמיד בחיבור הפעיל. אם נמדד אות אחר, אסור לערבב ביניהם.
    net: snap.transport === 'unknown' || (src === 'wifi' ? !onCell && snap.transport !== 'ethernet' : !onWifi),
  };
}

async function tick() {
  if (!document.hidden) {
    const [snap, pong] = await Promise.all([
      S.platform.snapshot().catch(() => ({ transport: 'none' })),
      S.platform.ping(PING_HOST).catch(() => ({ ms: null })),
    ]);
    const r = readSnapshot(snap);
    const reading = { t: Date.now(), ...r, ms: r.net ? pong.ms ?? null : undefined, pong: pong.ms ?? null };
    S.history.push(reading);
    if (S.history.length > 180) S.history.shift();

    const net = pingStats(S.history.slice(-20).filter((x) => x.ms !== undefined && x.src === r.src).map((x) => x.ms));
    const ids = S.history.filter((x) => x.src === r.src && x.id != null).map((x) => x.id);
    S.live = {
      ...r, ...snap, ...net, method: pong.method,
      hops: ids.filter((x, i) => i && x !== ids[i - 1]).length,
      score: qualityScore({ kind: r.kind, dbm: r.dbm, sinr: r.sinr, ...net }),
    };
    await watchOutage(snap);
    addToLog(reading);
    renderNow();
    if (!$('#view-home').hidden) renderHome();
    if (!$('#view-live').hidden) renderLive();
    if (!$('#view-home').hidden && S.history.length % 5 === 0) renderAdvice();
  }
  setTimeout(tick, TICK);
}

// ------------------------------------------------------------------ מצב

/** בזמן שהאפליקציה פתוחה נרשמת נקודה בכל 3 שניות; כשהמעקב פועל, הרישום מגיע מהשירות. */
function addToLog(r) {
  if (S.monitor) return;
  const last = S.log.at(-1);
  if (last && r.t - last.t < 3000) return;
  const on = r.pong != null ? true : S.outage ? false : null;
  S.log.push({ t: r.t, on, dbm: r.dbm, id: r.id, band: r.band, ms: r.pong, sinr: r.sinr, kind: r.kind });
  if (S.log.length > 6000) S.log.shift();
}

async function pullMonitor() {
  if (!S.platform.monitorLog || document.hidden) return;
  const since = S.monitorSeen || 0;
  const r = await S.platform.monitorLog(since).catch(() => null);
  if (!r) return;
  if (r.points.length) {
    S.monitorSeen = r.points.at(-1).t;
    const first = r.points[0].t;
    S.log = [...S.log.filter((p) => p.t < first), ...r.points].slice(-6000);
  }
  if (S.monitor !== r.on) { S.monitor = r.on; renderMonitor(); }
}

/** בזמן ניתוק האבחון לפי שכבות קודם; אחרת המסקנה נגזרת מציר הזמן. */
function currentVerdict(sum) {
  if (S.outage?.found) return { level: 'bad', ...S.outage.found };
  const recent = S.log.filter((p) => p.t > Date.now() - 15 * 60000);
  return verdict(S.live, recent.length > 6 ? summarize(recent) : sum);
}

function renderHome() {
  const sum = summarize(S.log);
  const v = currentVerdict(sum);
  const box = $('#verdict');
  const key = JSON.stringify([v.title, v.why, S.nearby]);
  if (box.dataset.key !== key) {
    box.dataset.key = key;
    box.dataset.level = v.level;
    const can = allowed(v.actions || []);
    box.replaceChildren(h('b', {}, v.title), h('p', {}, v.why), ...(S.nearby ? [h('p', {}, S.nearby)] : []),
      ...(can.length ? [h('div', { class: 'row' }, can.map((a, i) => h('button', { class: i ? '' : 'primary', onclick: (e) => outageAction(a, e.currentTarget) }, a.label)))] : []));
  }
  drawStrip();
  const long = Math.round(sum.longest / 1000);
  $('#strip-text').textContent = sum.uptime == null ? 'אוסף נתונים.'
    : `היה אינטרנט ${sum.uptime}% מהזמן. ${sum.drops ? `${sum.drops === 1 ? 'ניתוק אחד' : `${sum.drops} ניתוקים`}, הארוך ${long < 90 ? `${long} שניות` : `${Math.round(long / 60)} דקות`}.` : sum.uptime === 100 ? 'ללא ניתוקים.' : ''}${sum.swing >= 10 ? ` עוצמת האות השתנתה ב-\u2066${sum.swing} dB\u2069.` : ''}`;
  const cells = sum.cells.filter((c) => c.share >= 3).slice(0, 4);
  $('#cells').replaceChildren(...(cells.length > 1 ? [h('h3', {}, 'אנטנות שהטלפון השתמש בהן'),
    h('dl', {}, cells.map((c, i) => h('div', {}, h('dt', {}, `${i + 1}. `, ltr(c.kind === 'wifi' ? `${c.band ?? '?'}GHz` : `${KIND_NAME[c.kind] || ''} Band ${c.band ?? '?'}`), c.dbm != null ? ', ' : '', c.dbm != null ? ltr(`${Math.round(c.dbm)} dBm`) : ''),
      h('dd', {}, `${c.share}% מהזמן${c.uptime == null ? '' : `, אינטרנט ${c.uptime}%`}`))))] : []));
}

const allowed = (list) => list.filter((a) => (a.type === 'wifiScan' ? S.platform.caps.scan : a.type === 'shield' ? S.platform.caps.shield : a.type !== 'settings' || (S.platform.openSettings && (S.platform.name === 'android' || a.panel === 'wifi' || a.panel === 'location'))));

/** רצועת זמן: גובה וצבע לפי עוצמת האות, אדום כהה מלא = לא היה אינטרנט, ריק = לא נמדד. */
function drawStrip() {
  const canvas = $('#strip');
  const w = canvas.clientWidth, hgt = canvas.clientHeight;
  if (!w) return;
  const dpr = Math.min(3, devicePixelRatio || 1);
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(hgt * dpr);
  const c = canvas.getContext('2d');
  c.scale(dpr, dpr);
  const now = Date.now();
  const span = Math.max(3 * 60000, S.log.length ? now - S.log[0].t : 0);
  $('#strip-from').textContent = `לפני ${span < 5400000 ? `${Math.round(span / 60000)} דק׳` : `${(span / 3600000).toFixed(1)} שעות`}`;
  const cols = Math.floor(w / 4);
  const bins = Array.from({ length: cols }, () => null);
  for (const p of S.log) {
    const from = Math.floor((1 - (now - p.t) / span) * cols);
    const upto = Math.max(from, Math.floor((1 - (now - p.t - 6500) / span) * cols));
    for (let i = Math.max(0, from); i <= Math.min(cols - 1, upto); i++) {
      const b = bins[i] ||= { off: false, v: [] };
      if (p.on === false) b.off = true;
      if (p.dbm != null) b.v.push(signalScore(p.kind, p.dbm) / 100); else if (p.on) b.v.push(0.6);
    }
  }
  bins.forEach((b, i) => {
    if (!b) return;
    const level = b.v.length ? b.v.reduce((x, y) => x + y, 0) / b.v.length : 0;
    c.fillStyle = b.off ? '#7d1a1a' : colorAt(level);
    const bar = b.off ? hgt : 10 + (hgt - 14) * level;
    c.fillRect(i * 4, hgt - bar, 3, bar);
  });
}

function renderMonitor() {
  const p = S.platform;
  $('#monitor').replaceChildren(...(p.monitorStart ? [switchRow('מעקב גם כשהמסך כבוי', 'מתריע כשהאינטרנט חוזר ורושם מתי ולמה הוא נופל. צורך סוללה, ונעצר לבד אחרי 8 שעות', S.monitor, async (on) => {
    try { S.monitor = (await (on ? p.monitorStart() : p.monitorStop())).on; if (on) S.monitorSeen = 0; } catch (e) { toast(e.message, 'bad'); }
    renderMonitor();
  })] : []));
}

/** מעקב אחרי ניתוק: אבחון כל עוד אין אינטרנט, והתראה כשהוא חוזר. */
async function watchOutage(snap) {
  if (S.platform.name === 'demo') return;
  const online = isOnline(S.history.map((x) => x.pong), snap);
  if (online == null) return;
  if (online) {
    if (S.outage) {
      const sec = Math.round((Date.now() - S.outage.since) / 1000);
      toast(`האינטרנט חזר אחרי ${sec < 90 ? `${sec} שניות` : `${Math.round(sec / 60)} דקות`}`);
      finder.chime();
      S.outage = null;
      S.nearby = null;
      $('#outage').hidden = true;
    }
    return;
  }
  S.outage ||= { since: Date.now(), checked: 0 };
  // הנתב נבדק בנפרד: אם הוא עונה, התקלה אצל הספק ולא בקליטה
  if (snap.gateway && snap.transport === 'wifi' && Date.now() - S.outage.checked > 6000) {
    S.outage.checked = Date.now();
    S.outage.gatewayMs = (await S.platform.ping(snap.gateway).catch(() => null))?.ms ?? null;
  }
  S.outage.found = diagnoseOutage({ ...S.live, gatewayMs: S.outage.gatewayMs, shieldOn: S.shield.on });
  renderOutage(S.outage.found);
}

function renderOutage(d) {
  const box = $('#outage');
  const key = JSON.stringify([d.title, d.why, S.nearby]);
  if (!box.hidden && box.dataset.key === key) return; // לא מחליפים כפתור בזמן לחיצה
  box.dataset.key = key;
  box.hidden = false;
  const can = allowed(d.actions);
  box.replaceChildren(h('b', {}, d.title), h('p', {}, d.why),
    ...(S.nearby ? [h('p', {}, S.nearby)] : []),
    h('div', { class: 'row' }, can.map((a, i) => h('button', { class: i ? '' : 'primary', onclick: (e) => outageAction(a, e.currentTarget) }, a.label))),
    h('small', {}, 'המפה, הסונאר ומדידת האות ממשיכים לעבוד בלי אינטרנט.'));
}

async function outageAction(a, button) {
  if (a.type === 'find') return show('find');
  if (a.type === 'shield') { show('shield'); return setShield(true); }
  await busy(button, 'רגע…', async () => {
    if (a.type === 'settings') await S.platform.openSettings(a.panel);
    if (a.type === 'permissions' && !(await S.platform.askPermissions()).granted) await S.platform.openSettings('app');
    if (a.type === 'shieldOff') await setShield(false);
    if (a.type === 'wifiScan') {
      const list = await S.platform.scan();
      const open = list.filter((n) => n.open && n.ssid).sort((x, y) => y.dbm - x.dbm);
      S.nearby = !list.length ? 'לא נמצאו רשתות Wi-Fi. ייתכן שה-Wi-Fi כבוי.'
        : !open.length ? `נמצאו ${list.length} רשתות, וכולן דורשות סיסמה.`
        : `רשתות פתוחות: ${open.slice(0, 3).map((n) => `${n.ssid} (\u2066${n.dbm} dBm\u2069)`).join(', ')}. ברשת פתוחה לא נכנסים לבנק ולא מזינים סיסמאות.`;
    }
  });
}

function renderNow() {
  const { score, dbm, transport } = S.live;
  const b = $('#now-score');
  b.textContent = score ?? '–';
  b.style.background = score == null ? '' : colorAt(score / 100);
  b.style.color = score == null ? '' : score > 42 ? '#10130d' : '#fff';
  $('#now-text').replaceChildren(S.outage || transport === 'none' ? 'אין אינטרנט' : grade(score).text, ...(dbm == null ? [] : [h('br'), ltr(`${dbm} dBm`)]));
}

function renderLive() {
  const L = S.live;
  const cell = (label, value, unit) => h('div', {}, h('span', {}, label), h('b', {}, ltr(value), ' ', h('small', {}, unit)));
  $('#readout').replaceChildren(
    cell(L.src === 'cell' ? `אות ${KIND_NAME[L.kind] || ''}` : 'אות Wi-Fi', fmt(L.dbm), 'dBm'),
    cell('Ping', fmt(L.ping, L.ping < 10 ? 1 : 0), 'ms'),
    cell('Jitter', fmt(L.jitter, L.jitter < 10 ? 1 : 0), 'ms'),
    cell('אובדן חבילות', fmt(L.loss, L.loss % 1 ? 1 : 0), '%')
  );
  const last = S.history.slice(-120).filter((x) => x.src === L.src);
  $('#fig-signal').hidden = !S.platform.caps.signal;
  const [lo, hi] = rangeOf(L.kind);
  lineChart($('#c-signal'), last.map((x) => x.dbm), { min: lo - 5, max: hi + 5, color: '#7cc4ff', unit: 'dBm' });
  const pings = last.filter((x) => x.ms !== undefined).map((x) => x.ms);
  const top = Math.max(50, ...pings.filter((x) => x != null));
  lineChart($('#c-ping'), pings, { min: 0, max: Math.ceil(top / 50) * 50, color: '#ffc95c', unit: 'ms', gaps: true });

  let note = '';
  if (!S.platform.caps.signal) note = S.platform.name === 'browser'
    ? 'הדפדפן אינו חושף עוצמת אות, ולכן נמדדים כאן רק זמן התגובה והיציבות. ל-dBm אמיתי צריך את אפליקציית האנדרואיד או את התוכנה ל-Windows.'
    : 'השירות המקומי אינו רץ על Windows, ולכן אין גישה לעוצמת האות.';
  else if (L.permission === false) note = S.platform.name === 'android' ? 'חסרה הרשאת מיקום או טלפון, ולכן אנדרואיד מסתירה את נתוני האות.' : 'Windows חוסם את נתוני ה-Wi-Fi. יש להפעיל גישה למיקום לאפליקציות שולחן עבודה בהגדרות הפרטיות.';
  else if (L.location === false) note = 'שירותי המיקום כבויים, ולכן חלק מהנתונים חסרים.';
  else if (!L.net) note = L.src === 'cell' ? 'המכשיר מחובר ל-Wi-Fi, ולכן ה-Ping אינו שייך לאות הסלולרי ולא נכלל בציון. כדי למדוד את שניהם יחד יש לכבות Wi-Fi.' : L.transport === 'ethernet' ? 'המחשב מחובר בכבל, ולכן ה-Ping אינו שייך ל-Wi-Fi ולא נכלל בציון. ניתוק הכבל יאפשר למדוד את שניהם.' : 'המכשיר גולש בסלולר, ולכן ה-Ping אינו שייך ל-Wi-Fi ולא נכלל בציון.';
  $('#live-note').textContent = note;
  $('#live-note').hidden = !note;

  const rows = [];
  const add = (k, v, u = '') => v != null && v !== '' && rows.push(h('div', {}, h('dt', {}, k), h('dd', {}, ltr(`${v}${u}`))));
  if (L.src === 'wifi' && L.wifi) {
    const w = L.wifi;
    add('רשת', w.ssid); add('נקודת גישה (BSSID)', w.bssid); add('תדר', w.band, ' GHz'); add('ערוץ', w.channel); add('קצב קישור', w.linkMbps, ' Mbps');
  } else if (L.src === 'cell' && L.cell) {
    const c = L.cell;
    add('מפעיל', c.operator); add('טכנולוגיה', KIND_NAME[c.type]); add('Band', c.band); add('Cell ID', c.cellId); add('PCI', c.pci); add('TAC', c.tac); add('ARFCN', c.arfcn); add('RSRQ', c.rsrq, ' dB'); add('SINR', c.sinr, ' dB');
  }
  add('שיטת מדידת Ping', L.method);
  if (L.hops) add('מעברים בין תאים', L.hops);
  $('#details').replaceChildren(...rows);
}

// ------------------------------------------------------------------ מפה

function newMap(name = 'החלל שלי', w = 6, ht = 5) {
  return { id: uid(), name, w, h: ht, kind: null, samples: [], created: Date.now(), updated: Date.now() };
}

let saveTimer;
function changed() {
  S.map.updated = Date.now();
  view.recompute();
  renderMap();
  if (S.map.demo) return;
  clearTimeout(saveTimer);
  const map = S.map;
  saveTimer = setTimeout(() => S.platform.store.save(map).catch((e) => toast(`השמירה נכשלה: ${e.message}`, 'bad')), 400);
}

function openMap(map) {
  S.map = map;
  S.picked = null;
  view.target = null;
  view.compare = null;
  stopWalk();
  if (map.samples.length && !map.samples.some((s) => s.dbm != null)) view.layer = 'score';
  view.setMap(map);
  renderMap();
}

function setFlat(on) {
  if (!on && !terrain.ok) return toast('הדפדפן במכשיר הזה אינו תומך בתלת־ממד (WebGL2).', 'bad');
  if (!on && !view.fields.score) return toast('צריך לפחות דגימה אחת כדי להציג תבליט.', 'bad');
  flat = on;
  $('#map').hidden = !on;
  $('#terrain').hidden = on;
  if (on) terrain.stop(); else { feedTerrain(); terrain.start(); }
  view.draw();
  renderMap();
}

function feedTerrain() {
  const field = view.fields[view.layer];
  if (!field) return setFlat(true);
  terrain.contours = view.contours;
  terrain.setData(field, view.range, S.map.samples, view.best);
}

function startCompare(other) {
  if (!flat) setFlat(true);
  view.compare = other;
  view.recompute();
  if (!view.diff) { view.compare = null; view.recompute(); return toast('אין מספיק נתונים להשוואה.', 'bad'); }
  renderMap();
}

function renderMap() {
  const { map } = S;
  if (!flat) { if (view.fields.score) feedTerrain(); else { setFlat(true); return; } }
  $('#flip').setAttribute('aria-pressed', !flat);
  $('#flip').disabled = !!view.diff;
  $('#layers').hidden = !!view.diff;
  $('#cmp-note').hidden = !view.diff;
  if (view.diff) {
    const d = view.diff;
    const change = Math.round(d.mean);
    $('#cmp-note span').textContent = `לעומת "${view.compare.name}": ${change === 0 ? 'הציון הממוצע לא השתנה' : `הציון הממוצע ${change > 0 ? 'עלה' : 'ירד'} ב-${Math.abs(change)}`}. השתפרו ${d.better}% מהשטח, הורעו ${d.worse}%.`;
  }
  paintScale(view.diff ? DIFF_LUT : LUT);
  $('#room').textContent = `${map.name}, ${map.w}×${map.h} מ׳`;
  $('#demo-note').hidden = !map.demo;
  for (const b of $$('#layers button')) b.setAttribute('aria-pressed', b.dataset.layer === view.layer);
  $('#contours').setAttribute('aria-pressed', view.contours);
  const [lo, hi] = view.range;
  $('#lo').textContent = view.diff ? 'הורע' : view.layer === 'score' ? '0' : `${lo} dBm`;
  $('#hi').textContent = view.diff ? 'השתפר' : view.layer === 'score' ? '100' : `${hi} dBm`;

  const best = $('#best');
  const n = map.samples.length;
  if (!view.best) {
    best.replaceChildren(
      h('p', {}, h('strong', {}, n ? `נמדדו ${n} מתוך 3 נקודות לפחות` : 'המפה ריקה')),
      h('p', {}, n ? 'אחרי שלוש נקודות תופיע הנקודה הטובה ביותר.' : 'עומדים בנקודה בחדר, מקישים עליה במפה ולוחצים "דגימה".'),
      n || map.demo ? null : h('button', { class: 'link', onclick: () => openMap(demoMap()) }, 'לראות מפה לדוגמה')
    );
  } else {
    const p = view.best;
    const doubt = map.demo ? null : mapDoubt(map.samples);
    best.replaceChildren(...[
      doubt && h('div', { class: 'doubt' }, h('b', {}, doubt.title), h('p', {}, doubt.why),
        doubt.id === 'time' && h('button', { onclick: () => recheck(p) }, 'למדוד שוב את הנקודה הטובה')),
      h('p', {}, h('strong', {}, map.samples.every((s) => s.loss === 100) ? 'כאן האות הכי חזק, אבל באף נקודה לא היה אינטרנט' : `הנקודה הטובה ביותר, ציון ${Math.round(p.v)}`)),
      h('p', {}, metres(p)),
      h('p', {}, view.next.d > 1.2
        ? `${n} דגימות מכסות ${view.coverage}% מהשטח. המדידה הבאה שתתרום הכי הרבה: ${metres(view.next)}.`
        : `${n} דגימות מכסות ${view.coverage}% מהשטח.`),
      view.router && h('p', {}, view.router.inside
        ? `הנתב נמצא ככל הנראה ${metres(view.router)}, בטווח טעות של כ-${view.router.radius.toFixed(1)} מ׳.`
        : `הנתב נמצא ככל הנראה מחוץ לחלל, מעבר לקיר ${wallOf(view.router)}.`)
    ].filter(Boolean));
  }
  renderPicked();
  $('#undo').disabled = !n || !!map.demo;
  renderDock();
}

/** מדידה חוזרת בדיוק באותה דגימה, כדי לבדוק אם התוצאה חוזרת על עצמה. */
function recheck(p) {
  if (!flat) setFlat(true);
  const near = S.map.samples.reduce((a, b) => (Math.hypot(b.x - p.x, b.y - p.y) < Math.hypot(a.x - p.x, a.y - p.y) ? b : a));
  S.mode = 'point';
  view.walk = null;
  view.target = { x: near.x, y: near.y };
  view.draw();
  renderMap();
  toast('עומדים בנקודה הכחולה ולוחצים "דגימה"');
  scrollTo(0, 0);
}

function wallOf(p) {
  const { w, h: ht } = S.map;
  const over = [['השמאלי', -p.x], ['הימני', p.x - w], ['העליון', -p.y], ['התחתון', p.y - ht]];
  return over.reduce((a, b) => (b[1] > a[1] ? b : a))[0];
}

function renderPicked() {
  const el = $('#picked');
  const p = S.map.samples[S.picked];
  el.hidden = !p;
  if (!p) return;
  const bits = [p.dbm != null && `${Math.round(p.dbm)} dBm`, p.ping != null && `Ping ${Math.round(p.ping)}ms`, p.jitter != null && `Jitter ${Math.round(p.jitter)}ms`, p.loss != null && `Loss ${p.loss}%`, p.band && (S.map.kind === 'wifi' ? `${p.band}GHz` : `Band ${p.band}`)].filter(Boolean);
  el.replaceChildren(
    h('b', {}, `דגימה ${S.picked + 1}, ציון ${p.score ?? '–'}`),
    h('p', { class: 'muted' }, ltr(bits.join('  ·  '))),
    S.map.demo ? null : h('button', { class: 'link', onclick: () => { S.map.samples.splice(S.picked, 1); S.picked = null; if (!S.map.samples.length) S.map.kind = null; changed(); } }, 'מחיקת הדגימה')
  );
}

function renderDock() {
  const walking = !!view.walk;
  for (const b of $$('#mode button')) { b.setAttribute('aria-pressed', b.dataset.mode === S.mode); b.disabled = S.sampling; }
  const btn = $('#sample');
  if (S.sampling) return;
  btn.disabled = S.map.demo || !flat || !!view.diff || (S.mode === 'point' ? !view.target : !walking);
  btn.textContent = S.mode === 'point' ? 'דגימה' : 'סיום הליכה';
  $('#hint').textContent = !flat ? 'גרירה מסובבת את המפה. כדי לדגום חוזרים למפה השטוחה.' : view.diff ? 'כדי לדגום מסיימים את ההשוואה.' : S.map.demo ? 'כדי למדוד, פותחים מפה חדשה.'
    : S.mode === 'point' ? (view.target ? 'להחזיק את המכשיר יציב כעשר שניות.' : 'הקשה על המפה מסמנת היכן עומדים.')
    : walking ? 'ללכת בקו ישר ובקצב אחיד, ולהקיש במפה בכל פנייה ובסוף.' : 'הקשה על נקודת ההתחלה מפעילה הקלטה רציפה.';
}

/** קריאות -> דגימה. עוצמה מהקריאות עצמן; רשת מחלון רחב יותר, כדי שחבילה אחת לא תכריע. */
function toSample(pos, readings, netReadings = readings) {
  const kind = readings[0].kind;
  const dbm = median(readings.filter((r) => r.dbm != null).map((r) => r.dbm));
  const sinr = median(readings.filter((r) => r.sinr != null).map((r) => r.sinr));
  const net = pingStats(netReadings.filter((r) => r.ms !== undefined).map((r) => r.ms));
  const last = readings.at(-1);
  const level = readings.filter((r) => r.dbm != null).map((r) => r.dbm);
  const mean = level.reduce((a, b) => a + b, 0) / (level.length || 1);
  const sd = level.length > 1 ? +Math.sqrt(level.reduce((s, x) => s + (x - mean) ** 2, 0) / (level.length - 1)).toFixed(1) : null;
  return { x: +pos.x.toFixed(2), y: +pos.y.toFixed(2), dbm, ...net, sinr, sd, score: qualityScore({ kind, dbm, sinr, ...net }), n: readings.length, id: last.id, band: last.band, t: last.t };
}

function kindProblem(readings) {
  const kinds = new Set(readings.map((r) => r.kind));
  if (kinds.size > 1) return 'סוג הרשת התחלף באמצע המדידה. יש לדגום שוב.';
  const [kind] = kinds;
  if (S.map.kind && S.map.kind !== kind) return `המפה הזו נמדדה ב-${KIND_NAME[S.map.kind]}, וכעת נמדד ${KIND_NAME[kind]}. למפה חדשה או לחזור לרשת הקודמת.`;
  return null;
}

async function samplePoint() {
  const pos = { ...view.target };
  const map = S.map;
  S.sampling = true;
  renderDock();
  const from = Date.now();
  let got = [];
  await busy($('#sample'), 'מודד…', async (say) => {
    // שמונה קריאות: המודם מעדכן את העוצמה רק פעם בשתיים־שלוש שניות
    while (got.length < 8) {
      await new Promise((r) => setTimeout(r, 200));
      got = S.history.filter((r) => r.t > from);
      say(`מודד ${got.length}/8`);
      if (Date.now() - from > 50000) throw new Error('המדידה לא הושלמה. לבדוק שהאפליקציה פתוחה ופעילה.');
    }
    if (S.map !== map) return;
    const problem = kindProblem(got);
    if (problem) throw new Error(problem);
    const s = toSample(pos, got);
    if (s.score == null) throw new Error('לא התקבלו נתונים מהמכשיר, ולכן הדגימה לא נשמרה.');
    map.kind ||= got[0].kind;
    const done = mergeSample(map.samples, s);
    if (done.merged) done.sample.score = qualityScore({ kind: map.kind, ...done.sample });
    S.picked = null;
    view.target = null;
    changed();
    toast(done.merged ? `מדידה חוזרת: היה ${done.before.score}, עכשיו ${s.score}. נשמר הממוצע` : `נשמרה דגימה: ציון ${s.score}`);
  });
  S.sampling = false;
  renderMap();
}

function walkTap(p) {
  const now = { ...p, t: Date.now() };
  if (!view.walk) {
    view.walk = { path: [now] };
  } else {
    const from = view.walk.path.at(-1);
    const readings = S.history.filter((r) => r.t >= from.t && r.t <= now.t);
    const problem = readings.length ? kindProblem(readings) : 'לא נאספו קריאות בקטע הזה. כדאי ללכת לאט יותר.';
    if (problem) return toast(problem, 'bad');
    const spots = distributeWalk(from, now, readings)
      .map((g) => { const mid = g.readings[g.readings.length >> 1].t; return toSample(g, g.readings, S.history.filter((r) => Math.abs(r.t - mid) <= 5000)); })
      .filter((s) => s.score != null);
    if (spots.length) S.map.kind ||= readings[0].kind;
    S.map.samples.push(...spots);
    view.walk.path.push(now);
    toast(`נוספו ${spots.length} דגימות מהקטע`);
  }
  view.target = p;
  changed();
}

function stopWalk() { view.walk = null; view.target = null; }

function onTap(p, hit) {
  if (S.sampling || view.diff) return;
  if (S.platform.position) S.platform.position = p; // הדמיה: ההקשה מזיזה את המכשיר הווירטואלי
  if (S.mode === 'walk' && !S.map.demo) return walkTap(p);
  if (hit != null) { S.picked = hit; view.target = null; } else { S.picked = null; view.target = S.map.demo ? null : p; }
  view.draw();
  renderMap();
}

// ------------------------------------------------------------------ חלונות

function dialog(title, ...body) {
  const d = $('#dlg');
  d.replaceChildren(h('h2', {}, title), ...body);
  d.showModal();
  return d;
}

function roomDialog(isNew) {
  const m = isNew ? { name: 'החלל שלי', w: 6, h: 5 } : S.map;
  const name = h('input', { type: 'text', value: m.name, maxlength: '40', required: true });
  const w = h('input', { type: 'number', value: String(m.w), min: '1', max: '60', step: '0.1', required: true });
  const ht = h('input', { type: 'number', value: String(m.h), min: '1', max: '60', step: '0.1', required: true });
  const area = h('p', { class: 'muted' });
  const upd = () => (area.textContent = `שטח: ${(w.value * ht.value || 0).toFixed(1)} מ"ר`);
  w.oninput = ht.oninput = upd;
  upd();
  const d = dialog(isNew ? 'מפה חדשה' : 'שם וגודל החלל',
    h('form', {
      onsubmit: (e) => {
        e.preventDefault();
        const W = +w.value, H = +ht.value;
        if (isNew) { openMap(newMap(name.value.trim() || 'ללא שם', W, H)); changed(); } else {
          const outside = S.map.samples.filter((s) => s.x > W || s.y > H).length;
          if (outside && !confirm(`${outside} דגימות יישארו מחוץ לחלל החדש ויימחקו. להמשיך?`)) return;
          Object.assign(S.map, { name: name.value.trim() || 'ללא שם', w: W, h: H, samples: S.map.samples.filter((s) => s.x <= W && s.y <= H) });
          changed();
        }
        d.close();
      },
    },
    h('label', {}, 'שם', name),
    h('div', { class: 'two' }, h('label', {}, 'רוחב במטרים', w), h('label', {}, 'אורך במטרים', ht)), area,
    h('div', { class: 'row' }, h('button', { class: 'primary', type: 'submit' }, isNew ? 'פתיחת מפה' : 'שמירה'), h('button', { type: 'button', onclick: () => d.close() }, 'ביטול'))));
}

async function mapsDialog() {
  const list = await S.platform.store.list().catch(() => []);
  const d = dialog('מפות שמורות',
    ...(list.length ? list.map((m) => h('div', { class: 'item' },
      h('div', {}, h('b', {}, m.name), h('small', {}, `${m.w}×${m.h} מ׳, ${m.samples.length} דגימות, ${new Date(m.updated).toLocaleDateString('he-IL')}`)),
      h('button', { onclick: () => { d.close(); openMap(m); } }, 'פתיחה'),
      m.id !== S.map.id && m.w === S.map.w && m.h === S.map.h && m.kind === S.map.kind && m.samples.length >= 3 && S.map.samples.length >= 3
        && h('button', { onclick: () => { d.close(); startCompare(m); } }, 'השוואה'),
      h('button', {
        'aria-label': `מחיקת ${m.name}`,
        onclick: async () => {
          if (S.platform.name !== 'demo' && !confirm(`למחוק את "${m.name}"? אי אפשר לשחזר.`)) return;
          clearTimeout(saveTimer);
          await S.platform.store.remove(m.id);
          d.close();
          if (S.map.id === m.id) openMap(newMap());
          mapsDialog();
        },
      }, 'מחיקה'))) : [h('p', { class: 'muted' }, 'עדיין אין מפות. כל מפה נשמרת מעצמה אחרי הדגימה הראשונה.')]),
    h('div', { class: 'row' },
      h('button', { class: 'primary', onclick: () => { d.close(); roomDialog(true); } }, 'מפה חדשה'),
      h('button', { onclick: () => { d.close(); $('#file').click(); } }, 'ייבוא JSON'),
      h('button', { onclick: () => d.close() }, 'סגירה')));
}

function exportDialog() {
  const base = `SignalMap-${S.map.name.replace(/[^\p{L}\p{N}_-]+/gu, '_')}`;
  const save = async (name, blob) => { d.close(); try { if (await S.platform.exportFile(name, blob)) toast('הקובץ נשמר'); } catch (e) { toast(e.message, 'bad'); } };
  const d = dialog('ייצוא', h('div', { class: 'row' },
    h('button', { onclick: () => save(`${base}.json`, new Blob([JSON.stringify({ format: 'signalmap', version: 1, map: S.map }, null, 2)], { type: 'application/json' })) }, 'נתונים (JSON)'),
    h('button', { onclick: async () => save(`${base}.png`, await (flat ? view.toBlob() : new Promise((r) => $('#terrain').toBlob(r, 'image/png')))) }, 'תמונה (PNG)'),
    h('button', { onclick: () => d.close() }, 'ביטול')));
}

/** קובץ מיובא הוא קלט חיצוני: נלקחים רק שדות מוכרים ומספרים תקינים. */
function parseMap(text) {
  const raw = JSON.parse(text);
  const m = raw?.map;
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const w = num(m?.w), ht = num(m?.h);
  if (raw?.format !== 'signalmap' || !(w >= 1 && w <= 60 && ht >= 1 && ht <= 60) || !Array.isArray(m.samples)) throw new Error('הקובץ אינו מפה של SignalMap Pro');
  const samples = m.samples.slice(0, 5000).map((s) => ({
    x: num(s?.x), y: num(s?.y), dbm: num(s?.dbm), ping: num(s?.ping), jitter: num(s?.jitter), loss: num(s?.loss), score: num(s?.score), n: num(s?.n) ?? 1, sd: num(s?.sd), sinr: num(s?.sinr), t: num(s?.t) ?? 0,
    id: s?.id == null ? null : String(s.id).slice(0, 40), band: s?.band == null ? null : String(s.band).slice(0, 12),
  })).filter((s) => s.x >= 0 && s.x <= w && s.y >= 0 && s.y <= ht && s.x != null && s.y != null && s.score != null);
  return { ...newMap(String(m.name || 'מפה מיובאת').slice(0, 40), w, ht), kind: KIND_NAME[m.kind] ? m.kind : null, demo: m.demo === true || undefined, samples };
}

// ------------------------------------------------------------------ שיפור

function bestForAdvice() {
  return view.best && !S.map.demo && S.map.kind === S.live.kind ? { score: view.best.v, text: metres(view.best), doubt: !!mapDoubt(S.map.samples) } : null;
}

function renderAdvice() {
  const said = currentVerdict(summarize(S.log)).id;
  const list = advise({ caps: S.platform.caps, live: S.live, scan: S.scan, dns: S.dns, mtu: S.mtu, shieldOn: S.shield.on, best: bestForAdvice() }).filter((a) => a.id !== said && a.id !== 'cellweak');
  $('#advice').replaceChildren(...(list.length
    ? list.map((a) => h('div', { class: 'tip' },
        h('b', {}, a.level === 3 && h('span', { class: 'urgent' }, 'הכי משפיע'), a.title), h('p', {}, a.why),
        a.action && h('button', { onclick: (e) => runAction(a.action, e.currentTarget) }, a.action.label)))
    : [h('p', { class: 'muted' }, S.dns || S.scan ? 'לא נמצאה בעיה שאפשר לתקן מהמכשיר במצב הנוכחי.' : 'הבדיקה המעמיקה סורקת ערוצים, שרתי DNS ו-MTU, ונמשכת עד דקה.')]));
}

async function runAction(a, button) {
  const p = S.platform;
  if (a.type === 'map') return show('map');
  if (a.type === 'shield') { show('shield'); return setShield(true, a.server); }
  await busy(button, 'רגע…', async () => {
    if (a.type === 'permissions' && !(await p.askPermissions()).granted) await p.openSettings('app');
    if (a.type === 'settings') await p.openSettings(a.panel);
    if (a.type === 'dns') { await p.applyDns(a.server); toast(`ה-DNS הוחלף ל-${a.server}`); S.dns = await p.dns(); }
    if (a.type === 'mtu') { await p.applyMtu(a.mtu); toast(`MTU הוגדר ל-${a.mtu}`); S.mtu = await p.mtu(PING_HOST); }
    if (a.type === 'dns' || a.type === 'mtu') await refreshChanges();
  });
  renderDiag();
}

async function refreshChanges() {
  if (!S.platform.changes) return;
  S.changes = await S.platform.changes().catch(() => null);
  const bits = [S.changes?.dns && 'DNS', S.changes?.mtu && 'MTU'].filter(Boolean);
  $('#revert-row').hidden = !bits.length;
  $('#revert-text').textContent = `התוכנה שינתה: ${bits.join(', ')}.`;
}

async function diagnose(button) {
  const { platform: p } = S;
  if (!p.caps.scan && !p.caps.dns) return toast('הדפדפן לא מאפשר סריקת ערוצים, DNS ו-MTU. זה קיים באפליקציה ובתוכנה ל-Windows.', 'bad');
  await busy(button, 'מאבחן…', async (say) => {
    const errors = [];
    const step = async (label, name, work) => { say(label); try { S[name] = await work(); } catch (e) { errors.push(e.message); } renderDiag(); };
    if (p.caps.scan) await step('סורק ערוצים…', 'scan', () => p.scan());
    if (p.caps.dns) await step('בודק DNS…', 'dns', () => p.dns());
    if (p.caps.mtu) await step('בודק MTU…', 'mtu', () => p.mtu(PING_HOST));
    if (errors.length) toast(errors[0], 'bad');
  });
}

function bars(rows) {
  const max = Math.max(...rows.map((r) => r.value ?? 0), 0.01);
  return h('div', { class: 'bars' }, rows.map((r) => h('div', { class: r.own ? 'own' : '' },
    ltr(r.name), h('div', { class: 'track' }, h('i', { style: { width: `${((r.value ?? 0) / max) * 100}%` } })), h('span', {}, r.text))));
}

function renderDiag() {
  renderAdvice();
  const out = [];
  if (S.scan) {
    for (const band of ['2.4', '5']) {
      if (!S.scan.some((n) => n.band === band)) continue;
      const own = S.live.wifi?.band === band ? S.live.wifi : null;
      out.push(h('h3', {}, 'עומס ערוצים, ', ltr(`${band}GHz`)),
        bars(channelLoad(S.scan, band, S.live.wifi?.bssid).map((c) => ({ name: `ch ${c.channel}`, value: c.load, own: own?.channel === c.channel, text: `${c.count === 0 ? 'פנוי' : c.count === 1 ? 'רשת אחת' : `${c.count} רשתות`}${own?.channel === c.channel ? ', שלך' : ''}` }))));
    }
    if (!S.scan.length) out.push(h('h3', {}, 'ערוצים'), h('p', { class: 'muted' }, 'הסריקה לא החזירה רשתות. אנדרואיד מגבילה ל-4 סריקות בשתי דקות.'));
  }
  if (S.dns) out.push(h('h3', {}, 'שרתי DNS, זמן מענה'), bars(S.dns.map((d) => ({ name: d.server, value: d.ms, own: d.current, text: d.ms == null ? 'לא ענה' : `${Math.round(d.ms)}ms${d.current ? ', נוכחי' : ''}` }))));
  if (S.mtu) out.push(h('h3', {}, 'MTU'), h('p', {}, S.mtu.path
    ? `החבילה הגדולה ביותר שעוברת בשלמותה: ${S.mtu.path} בתים.${S.mtu.current ? ` ההגדרה הנוכחית: ${S.mtu.current}.` : ''}${S.platform.name === 'android' ? ' באנדרואיד אי אפשר לשנות MTU בלי root, ולכן זו בדיקה בלבד.' : ''}`
    : 'הרשת חוסמת את הבדיקה, ולכן אין המלצה.'));
  $('#diag').replaceChildren(...out);
}

// ------------------------------------------------------------------ מגן

const CATS = [
  ['ads', 'פרסומות', 'שרתי פרסום מוכרים'],
  ['telemetry', 'מעקב וסטטיסטיקה', 'דיווחי שימוש של אתרים ואפליקציות'],
  ['updates', 'עדכוני תוכנה', 'חוסם גם עדכוני אבטחה. רק לזמן קצר'],
];

async function domains() {
  S.blocklist ||= await (await fetch('data/blocklist.json')).json();
  return CATS.filter(([k]) => S.cats[k]).flatMap(([k]) => S.blocklist[k]);
}

async function setShield(on, server) {
  try {
    if (server) S.dnsServer = server;
    S.shield = await S.platform.shieldSet(on, await domains(), S.dnsServer || '1.1.1.1');
    toast(S.shield.on ? 'המגן פועל' : 'המגן כבוי');
  } catch (e) { toast(e.message, 'bad'); }
  renderShield();
}

function switchRow(title, sub, checked, onchange) {
  return h('label', { class: 'switch' }, h('span', {}, title, h('small', {}, sub)), h('input', { type: 'checkbox', role: 'switch', checked, onchange: (e) => onchange(e.target.checked) }));
}

function renderShield() {
  const { caps } = S.platform;
  const el = $('#shield');
  if (!caps.shield) {
    el.replaceChildren(h('p', { class: 'note' }, 'דפדפן לא יכול לחסום תעבורה של אפליקציות אחרות. המגן פועל באפליקציית האנדרואיד (VPN מקומי שמסנן DNS) ובתוכנה ל-Windows (פרוקסי מקומי).'));
    $('#queue').replaceChildren();
    return;
  }
  const s = S.shield;
  const vpn = caps.shield === 'vpn';
  el.replaceChildren(
    switchRow('מגן פעיל', vpn ? 'מסנן שמות אתרים בתוך המכשיר. רק שאילתות DNS עוברות דרכו' : 'פרוקסי מקומי לאפליקציות שמכבדות את הגדרת הפרוקסי של Windows', s.on, (on) => setShield(on)),
    ...CATS.map(([k, t, sub]) => switchRow(t, sub, S.cats[k], (on) => { S.cats[k] = on; if (S.shield.on) setShield(true); })),
    ...(caps.metered ? [switchRow('רשת מדודה', 'Windows משהה עדכונים וסנכרון רקע ברשת ה-Wi-Fi הזו', !!s.metered, async (on) => {
      try { await S.platform.setMetered(on); s.metered = on; } catch (e) { toast(e.message, 'bad'); } renderShield();
    })] : []),
    h('dl', { id: 'shield-stats' })
  );
  renderShieldStats();
}

function renderShieldStats() {
  const s = S.shield;
  const row = (k, v) => h('div', {}, h('dt', {}, k), h('dd', {}, ltr(v)));
  const el = $('#shield-stats');
  if (!el) return;
  el.replaceChildren(...(s.on ? [
    row('בקשות', s.requests ?? 0), row('נחסמו', s.blocked ?? 0), row('ניסיונות חוזרים', s.retries ?? 0),
    s.rescued ? row('הצליחו בניסיון חוזר', s.rescued) : null, s.stale ? row('תשובות DNS מהזיכרון', s.stale) : null,
  ].filter(Boolean) : []));
}

const DL_STATE = { queued: 'ממתין', running: 'מוריד', waiting: 'ממתין לניסיון הבא', done: 'הושלם', failed: 'נכשל' };

async function renderQueue() {
  if (!S.platform.caps.downloads) return;
  let form = $('#queue form');
  if (!form) {
    const url = h('input', { type: 'url', placeholder: 'https://', required: true, dir: 'ltr', 'aria-label': 'כתובת הקובץ' });
    form = h('form', { class: 'inline', onsubmit: async (e) => {
      e.preventDefault();
      try { await S.platform.addDownload(url.value); url.value = ''; renderQueue(); } catch (err) { toast(err.message, 'bad'); }
    } }, url, h('button', { type: 'submit' }, 'הוספה'));
    $('#queue').replaceChildren(h('h3', {}, 'הורדות עמידות'), h('p', { class: 'muted' }, 'הורדה שנקטעת ממשיכה מהמקום שבו נעצרה, אם השרת תומך בכך.'), form, h('div', { id: 'dl' }));
  }
  const items = await S.platform.downloads().catch(() => []);
  const mb = (b) => (b / 1e6).toFixed(1);
  $('#dl').replaceChildren(...items.map((d) => h('div', { class: 'item' },
    h('div', {}, ltr(d.name), h('small', {}, `${DL_STATE[d.state] || d.state}, `, ltr(d.total ? `${mb(d.received)} / ${mb(d.total)} MB` : `${mb(d.received)} MB`), d.attempts > 1 ? `, ניסיון ${d.attempts}` : '', d.error && d.state !== 'done' ? `, ${d.error}` : ''),
      d.state !== 'done' && h('progress', { max: 1, value: d.total ? d.received / d.total : 0 })),
    d.state === 'failed' && S.platform.retryDownload && h('button', { onclick: async () => { await S.platform.retryDownload(d.id); renderQueue(); } }, 'ניסיון נוסף'),
    h('button', { onclick: async () => { await S.platform.removeDownload(d.id); renderQueue(); }, 'aria-label': `הסרת ${d.name}` }, 'הסרה'))));
}

setInterval(async () => {
  if (document.hidden || !S.platform || $('#view-shield').hidden || !S.platform.caps.shield) return;
  const was = S.shield.on;
  S.shield = await S.platform.shieldStatus().catch(() => S.shield);
  if (was !== S.shield.on) renderShield(); else renderShieldStats();
  renderQueue();
}, 2000);

// ------------------------------------------------------------------ עדכונים

const UPDATE_TEXT = { idle: '', working: 'בודק ומוריד עדכון', current: 'זו הגרסה האחרונה', ready: 'עדכון מוכן להתקנה', permission: 'עדכון מוכן, וחסר אישור התקנה', manual: 'יש גרסה חדשה להורדה', installing: 'מתקין', failed: '' };

function renderUpdate(u) {
  S.update = u;
  const bar = $('#update');
  const wanted = { ready: 'להתקין עכשיו', permission: 'לאשר התקנת עדכונים', manual: 'לדף ההורדה' }[u.state];
  bar.hidden = !wanted;
  if (wanted) {
    $('span', bar).textContent = u.error || (u.state === 'permission' ? `גרסה ${u.latest || 'חדשה'} ירדה. אישור חד־פעמי יאפשר לאפליקציה להתעדכן לבד.` : `גרסה ${u.latest || 'חדשה'} ${u.state === 'manual' ? 'זמינה' : 'מוכנה. האפליקציה תיסגר לרגע'}.`);
    const b = $('button', bar);
    b.textContent = wanted;
    b.onclick = () => busy(b, 'רגע…', async () => {
      if (u.state === 'ready') renderUpdate(await S.platform.updateInstall()); else await S.platform.openSettings('updates');
    });
  }
  const check = h('button', { onclick: () => busy(check, 'בודק…', checkUpdate) }, 'בדיקת עדכון');
  $('#about').replaceChildren(h('h3', {}, 'גרסה ', ltr(u.version)),
    h('p', { class: 'muted' }, u.error || UPDATE_TEXT[u.state] || ''),
    switchRow('עדכון אוטומטי', 'גרסה חדשה יורדת לבד ומותקנת כשהאפליקציה סגורה', u.auto, async (on) => renderUpdate(await S.platform.updateAuto(on))),
    h('div', { class: 'row' }, check));
}

async function checkUpdate() { renderUpdate(await S.platform.updateCheck()); }

async function startUpdates() {
  if (!S.platform.updateStatus) return;
  const u = await S.platform.updateStatus().catch(() => null);
  if (!u) return;
  renderUpdate(u);
  const run = () => S.update.auto && checkUpdate().catch(() => {});
  setTimeout(run, 8000); // קודם המדידה, אחר כך העדכון
  setInterval(run, 6 * 3600 * 1000);
  document.addEventListener('visibilitychange', async () => { if (!document.hidden) renderUpdate(await S.platform.updateStatus()); });
}

// ------------------------------------------------------------------ ניווט ואתחול

function show(name) {
  document.body.dataset.view = name;
  for (const s of $$('main section')) s.hidden = s.id !== `view-${name}`;
  for (const b of $$('nav button')) b.dataset.view === name ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current');
  scrollTo(0, 0);
  if (name === 'map') { view.draw(); if (!flat) terrain.start(); } else terrain.stop();
  if (name === 'find') finder.show(); else finder.hide();
  if (name === 'live') renderLive();
  if (name === 'home') { renderHome(); renderDiag(); refreshChanges(); }
  if (name === 'shield') { renderShield(); renderQueue(); }
}

function wire() {
  $$('nav button').forEach((b) => (b.onclick = () => show(b.dataset.view)));
  $$('#layers button').forEach((b) => (b.onclick = () => {
    if (b.dataset.layer === 'dbm' && !view.fields.dbm && S.map.samples.length) return toast('אין במפה הזו מדידות dBm, רק נתוני רשת.', 'bad');
    view.layer = b.dataset.layer; view.draw(); renderMap();
  }));
  $('#flip').onclick = () => setFlat(!flat);
  $('#cmp-close').onclick = () => { view.compare = null; view.recompute(); renderMap(); };
  $('#contours').onclick = () => { view.contours = !view.contours; view.draw(); renderMap(); };
  $$('#mode button').forEach((b) => (b.onclick = () => { S.mode = b.dataset.mode; stopWalk(); view.draw(); renderMap(); }));
  $('#sample').onclick = () => { if (S.mode === 'point') samplePoint(); else { stopWalk(); view.draw(); renderMap(); } };
  $('#undo').onclick = () => { S.map.samples.pop(); S.picked = null; if (!S.map.samples.length) S.map.kind = null; changed(); };
  $('#room').onclick = () => (S.map.demo ? roomDialog(true) : roomDialog(false));
  $('#demo-close').onclick = () => roomDialog(true);
  $('#maps').onclick = mapsDialog;
  $('#export').onclick = exportDialog;
  $('#file').onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try { openMap(parseMap(await f.text())); changed(); toast('המפה יובאה'); } catch (err) { toast(err instanceof SyntaxError ? 'הקובץ אינו JSON תקין' : err.message, 'bad'); }
  };
  $$('#source button').forEach((b) => (b.onclick = () => {
    S.source = b.dataset.src;
    $$('#source button').forEach((x) => x.setAttribute('aria-pressed', x === b));
  }));
  $('#source').hidden = S.platform.name !== 'android';
  $('#bw').onclick = (e) => busy(e.currentTarget, 'מודד…', async () => {
    const r = await measureBandwidth();
    $('#bw-out').replaceChildren('הורדה: ', ltr(`${r.mbps.toFixed(r.mbps < 10 ? 2 : 0)} Mbps`), `, נוצלו ${(r.used / 1e6).toFixed(1)}MB. זו הערכה מחיבור יחיד.`);
  });
  $('#diagnose').onclick = (e) => diagnose(e.currentTarget);
  $('#revert').onclick = (e) => busy(e.currentTarget, 'מחזיר…', async () => { await S.platform.revert(); await refreshChanges(); toast('ההגדרות הקודמות הוחזרו'); });
}

function paintScale(lut = LUT) {
  const c = $('#scale').getContext('2d');
  const img = c.createImageData(1024, 1);
  for (let i = 0; i < 1024; i++) img.data.set([lut[i * 3], lut[i * 3 + 1], lut[i * 3 + 2], 255], i * 4);
  c.putImageData(img, 0, 0);
}

async function start() {
  view = new MapView($('#map'), onTap);
  paintScale();
  S.platform = await detectPlatform();
  terrain = new Terrain($('#terrain'), $('#peak'));
  finder = new Finder(async () => {
    const r = readSnapshot(await S.platform.snapshot());
    return { kind: r.kind, dbm: r.dbm, score: S.live.score };
  }, S.platform);
  if (S.platform.name === 'demo') { S.platform.spinning = () => finder.radar; $('#sim-note').hidden = false; $('#export').hidden = true; $('#bw').parentElement.hidden = true; }
  wire();
  const saved = await S.platform.store.list().catch(() => []);
  openMap(saved[0] || (S.platform.name === 'demo' ? demoMap() : newMap()));
  document.fonts?.ready.then(() => view.draw());
  if (S.platform.caps.shield) S.shield = await S.platform.shieldStatus().catch(() => S.shield);
  renderMonitor();
  show('home');
  await pullMonitor();
  setInterval(pullMonitor, 4000);
  tick();
  startUpdates();
  if (S.platform.name === 'browser' && 'serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('service-worker.js').catch(() => {});
  }
}

start();
