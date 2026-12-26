import test from 'node:test';
import assert from 'node:assert/strict';
import { LUT, idwField, sampleField, bestSpot, nextSpot, contour, contourLevels, paintField, distributeWalk } from '../web/js/heatmap.js';
import { qualityScore, pingStats, signalScore } from '../web/js/score.js';
import { advise, channelLoad } from '../web/js/advice.js';

const PTS = [{ x: 1, y: 1, v: -50 }, { x: 5, y: 1, v: -80 }, { x: 3, y: 4, v: -65 }];

test('הסקאלה: 1024 רשומות, מעל 256 גוונים שונים, ללא קפיצות', () => {
  assert.equal(LUT.length, 1024 * 3);
  const seen = new Set();
  let jump = 0;
  for (let i = 0; i < 1024; i++) {
    seen.add(LUT.slice(i * 3, i * 3 + 3).join());
    if (i) for (let c = 0; c < 3; c++) jump = Math.max(jump, Math.abs(LUT[i * 3 + c] - LUT[i * 3 - 3 + c]));
  }
  assert.ok(seen.size > 500, `רק ${seen.size} גוונים`);
  assert.ok(jump <= 4, `קפיצה של ${jump}`);
});

test('IDW נשאר בטווח המדידות ומשחזר אותן בקירוב', () => {
  const f = idwField(PTS, 6, 5);
  for (const v of f.v) assert.ok(v >= -80.001 && v <= -49.999);
  for (const p of PTS) assert.ok(Math.abs(sampleField(f, p.x, p.y) - p.v) < 1.5);
});

test('Best Spot סמוך למדידה הטובה; הנקודה הבאה רחוקה ממדידות', () => {
  const f = idwField(PTS, 6, 5);
  const b = bestSpot(f);
  assert.ok(Math.hypot(b.x - 1, b.y - 1) < 0.2);
  const n = nextSpot(f);
  assert.ok(PTS.every((p) => Math.hypot(p.x - n.x, p.y - n.y) > 2));
});

test('קווי הגובה עוברים בדיוק ברמה המבוקשת, ורציפים', () => {
  const f = idwField(PTS, 6, 5);
  const levels = contourLevels(f);
  assert.ok(levels.length >= 3);
  for (const l of levels) {
    const seg = contour(f, l);
    assert.ok(seg.length);
    const ends = new Map();
    for (const [a, b, c, d] of seg) {
      assert.ok(Math.abs(sampleField(f, a, b) - l) < 0.01);
      for (const [x, y] of [[a, b], [c, d]]) { const k = `${x.toFixed(4)},${y.toFixed(4)}`; ends.set(k, (ends.get(k) || 0) + 1); }
    }
    for (const [k, n] of ends) {
      const [x, y] = k.split(',').map(Number);
      const wall = x < 1e-3 || y < 1e-3 || x > 5.999 || y > 4.999;
      assert.ok(n >= 2 || wall, `קו קטוע ב-${k}`);
    }
  }
});

test('ציור: כל פיקסל מקבל צבע; יותר מ-256 גוונים בתמונה', () => {
  const img = { width: 300, height: 250, data: new Uint8ClampedArray(300 * 250 * 4) };
  paintField(img, idwField(PTS, 6, 5), [-90, -45]);
  const seen = new Set();
  for (let i = 0; i < img.data.length; i += 4) { assert.ok(img.data[i + 3] > 0); seen.add((img.data[i] << 16) | (img.data[i + 1] << 8) | img.data[i + 2]); }
  assert.ok(seen.size > 256, `${seen.size}`);
});

test('דגימה יחידה ושדה אחיד אינם נכשלים', () => {
  const f = idwField([{ x: 1, y: 1, v: 50 }], 6, 5);
  assert.deepEqual(contourLevels(f), []);
  assert.ok(bestSpot(f));
});

test('הליכה: קריאות מתפזרות לפי זמן', () => {
  const r = Array.from({ length: 10 }, (_, i) => ({ t: 1000 + i * 1000 + 500 }));
  const g = distributeWalk({ x: 0, y: 0, t: 1000 }, { x: 5, y: 0, t: 11000 }, r, 0.5);
  assert.equal(g.length, 10);
  assert.ok(Math.abs(g[0].x - 0.25) < 1e-9 && Math.abs(g[9].x - 4.75) < 1e-9);
});

test('ציון: רכיב חסר לא מנוחש, ובלי אינטרנט הציון מוגבל', () => {
  assert.equal(qualityScore({ kind: 'wifi' }), null);
  assert.equal(qualityScore({ kind: 'wifi', dbm: -45 }), 100);
  assert.equal(qualityScore({ kind: 'wifi', loss: 100 }), 0);
  assert.equal(qualityScore({ kind: 'wifi', dbm: -45, loss: 100 }), 40);
  const good = qualityScore({ kind: 'wifi', dbm: -50, ping: 25, jitter: 2, loss: 0 });
  const bad = qualityScore({ kind: 'wifi', dbm: -82, ping: 300, jitter: 60, loss: 12 });
  assert.ok(good > 85 && bad < 35, `${good} ${bad}`);
  assert.ok(signalScore('LTE', -100) > signalScore('wifi', -100));
});

test('Ping/Jitter/Loss', () => {
  assert.deepEqual(pingStats([10, 20, null, 30]), { ping: 20, jitter: 10, loss: 25 });
  assert.deepEqual(pingStats([null, null]), { ping: null, jitter: null, loss: 100 });
});

test('המלצות: 5GHz חלש -> 2.4GHz, ערוץ פנוי, DNS מהיר', () => {
  const wifi = { ssid: 'בית', bssid: 'aa', band: '5', channel: 36, dbm: -78 };
  const scan = [{ ssid: 'בית', bssid: 'bb', band: '2.4', channel: 6, dbm: -60 }];
  const dns = [{ server: '192.168.1.1', name: 'נתב', ms: 90, loss: 0, current: true }, { server: '1.1.1.1', name: 'Cloudflare', ms: 12, loss: 0 }];
  const ids = advise({ caps: { applyDns: true, shield: 'proxy' }, live: { kind: 'wifi', dbm: -78, wifi, score: 30 }, scan, dns }).map((a) => a.id);
  for (const id of ['band24', 'dns', 'shield']) assert.ok(ids.includes(id), id);
  assert.deepEqual(advise({ live: {} }), []);

  const busy = [1, 2, 3, 1, 6].map((channel, i) => ({ ssid: `n${i}`, bssid: `x${i}`, band: '2.4', channel, dbm: -45 }));
  const loads = channelLoad(busy, '2.4', 'me');
  assert.equal(loads.reduce((a, c) => (c.load < a.load ? c : a)).channel, 11);
  const ch = advise({ live: { kind: 'wifi', dbm: -55, wifi: { ssid: 'z', bssid: 'me', band: '2.4', channel: 1 } }, scan: busy });
  assert.ok(ch.some((a) => a.id === 'channel' && a.title.includes('11')));
});

import { locateSource, direction, BINS } from '../web/js/locate.js';
import { diffField } from '../web/js/heatmap.js';

const room = [[0.5, 0.5], [2, 0.6], [3.7, 0.4], [5.5, 0.6], [0.6, 2.5], [3, 2.4], [5.4, 2.6], [0.5, 4.5], [3, 4.4], [5.5, 4.6]];
const noise = (i) => Math.sin(i * 12.9) * 1.2;
const heard = (sx, sy) => room.map(([x, y], i) => ({ x, y, id: 'r', dbm: -45 - 28 * Math.log10(Math.max(0.4, Math.hypot(x - sx, y - sy))) + noise(i) }));

test('איתור נתב: בתוך החדר ומחוצה לו', () => {
  for (const [x, y] of [[4.2, 1.3], [1.5, 3.6]]) {
    const r = locateSource(heard(x, y), 6, 5);
    assert.ok(r && r.inside && Math.hypot(r.x - x, r.y - y) < 0.8, JSON.stringify(r));
  }
  const out = locateSource(heard(7.5, 2.5), 6, 5);
  assert.ok(out && !out.inside && out.x > 6, JSON.stringify(out));
});

test('איתור נתב: רעש אקראי, שדה אחיד או כמה נקודות גישה אינם נותנים תשובה', () => {
  assert.equal(locateSource(room.map(([x, y]) => ({ x, y, id: 'r', dbm: -60 })), 6, 5), null);
  assert.equal(locateSource(room.map(([x, y], i) => ({ x, y, id: 'r', dbm: -60 + 12 * Math.sin(i * 78.233) })), 6, 5), null);
  assert.equal(locateSource(heard(4, 1).map((s, i) => ({ ...s, id: i % 2 })), 6, 5), null);
});

test('מכ"ם: מוצא כיוון ומודה כשאין', () => {
  const bins = (f) => Array.from({ length: BINS }, (_, i) => ({ sum: f(((i + 0.5) / BINS) * 360, i), n: 1 }));
  const r = direction(bins((d, i) => -60 + 4 * Math.cos(((d - 250) * Math.PI) / 180) + noise(i)));
  assert.ok(r.clear && Math.abs(r.heading - 250) < 10, JSON.stringify(r));
  assert.equal(direction(bins((_, i) => -60 + noise(i))).clear, false);
  assert.equal(direction(bins(() => -60).map((b, i) => (i < 10 ? b : { sum: 0, n: 0 }))).ready, false);
});

test('השוואה: הפרש ואחוזי שטח', () => {
  const a = idwField([{ x: 1, y: 1, v: 70 }], 6, 5);
  const b = idwField([{ x: 1, y: 1, v: 50 }], 6, 5);
  const d = diffField(a, b);
  assert.ok(Math.abs(d.mean - 20) < 1e-3 && d.better === 100 && d.worse === 0);
});

test('ציון: הפרעות בסלולר מורידות את הציון', () => {
  const base = { kind: 'LTE', dbm: -94, ping: 32, jitter: 11, loss: 0 };
  assert.ok(qualityScore({ ...base, sinr: 0 }) < qualityScore(base) - 5);
  assert.ok(qualityScore({ ...base, sinr: 20 }) > qualityScore({ ...base, sinr: 5 }));
});

import { readFileSync } from 'node:fs';
test('מספר הגרסה זהה בכל הפלטפורמות', () => {
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  const { version } = JSON.parse(read('package.json'));
  const [a, b, c] = version.split('.').map(Number);
  assert.equal(JSON.parse(read('mobile/package.json')).version, version);
  const gradle = read('mobile/android/app/build.gradle');
  assert.ok(gradle.includes(`versionName "${version}"`) && gradle.includes(`versionCode ${a * 10000 + b * 100 + c}\n`));
  assert.ok(read('desktop/signalmap/__init__.py').includes(`"${version}"`));
  assert.ok(read('desktop/installer.iss').includes(`AppVersion "${version}"`));
  assert.ok(read('web/service-worker.js').includes(`v${version}'`));
});

import { isOnline, diagnoseOutage } from '../web/js/outage.js';

test('בלי אינטרנט המפה עדיין מבדילה בין נקודות', () => {
  const at = (dbm, rest) => qualityScore({ kind: 'LTE', dbm, ...rest });
  assert.ok(at(-90, { loss: 100 }) > at(-115, { loss: 100 }) + 10);
  assert.ok(at(-100, { ping: 60, jitter: 15, loss: 0 }) > at(-80, { loss: 100 }));
});

test('זיהוי ניתוק: חבילה בודדת לא נחשבת, וחיבור שאושר דורש יותר ראיות', () => {
  assert.equal(isOnline([], {}), null);
  assert.equal(isOnline([null, null, null], {}), null);
  assert.equal(isOnline([null, null, 40, null], {}), true);
  assert.equal(isOnline([null, null, null, null], {}), false);
  assert.equal(isOnline([null, null, null, null], { validated: true }), null);
  assert.equal(isOnline([30], { transport: 'none' }), false);
});

test('אבחון ניתוק לפי שכבה', () => {
  const t = (x) => diagnoseOutage(x).title;
  assert.match(t({ transport: 'none', airplane: true }), /טיסה/);
  assert.match(t({ transport: 'wifi', wifi: { dbm: -50 }, gatewayMs: 3 }), /הנתב עובד/);
  assert.match(t({ transport: 'wifi', wifi: { dbm: -85 } }), /חלש מדי/);
  assert.match(t({ transport: 'wifi', wifi: { dbm: -50 }, portal: true }), /כניסה/);
  assert.match(t({ transport: 'none', dataEnabled: false }), /כבויים/);
  assert.match(t({ transport: 'none', kind: 'LTE', dbm: null }), /שום קליטה/);
  assert.match(t({ transport: 'none', kind: 'LTE', dbm: null, cell: { foreign: -90 } }), /המפעיל שלך/);
  assert.equal(diagnoseOutage({ transport: 'cellular', kind: 'LTE', dbm: -95, shieldOn: true }).actions[0].type, 'shieldOff');
  assert.match(t({ transport: 'cellular', kind: 'LTE', dbm: -118 }), /חלש מדי/);
});

import { summarize, verdict, mapDoubt, mergeSample } from '../web/js/timeline.js';

const line = (n, f) => Array.from({ length: n }, (_, i) => ({ t: i * 3000, kind: 'LTE', id: 'a', band: '3', dbm: -90, sinr: 12, on: true, ms: 40, ...f(i) }));
const live = { kind: 'LTE', dbm: -90, sinr: 12, ping: 40, jitter: 8, loss: 0 };

test('ציר זמן: ניתוקים, זמן מחובר והפסקה ברישום', () => {
  const s = summarize(line(101, (i) => ({ on: i < 40 || i >= 60 })));
  assert.deepEqual([s.drops, s.uptime, s.longest], [1, 80, 60000]);
  const gap = summarize([{ t: 0, on: true }, { t: 3000, on: true }, { t: 3600000, on: true }]);
  assert.ok(gap.minutes < 1);
  assert.equal(summarize([]).uptime, null);
});

test('מסקנה: קפיצה לאנטנה גרועה, ניתוקים, הפרעות, תקין', () => {
  const hop = line(100, (i) => (i % 20 < 10 ? {} : { id: 'b', band: '28', dbm: -112, on: false, ms: null }));
  const v = verdict(live, summarize(hop));
  assert.ok(v.title.includes('קופץ') && v.why.includes('Band 3') && v.why.includes('Band 28'), v.why);
  assert.match(verdict(live, summarize(line(100, (i) => ({ on: i % 10 < 6 })))).title, /מתנתק/);
  assert.match(verdict({ ...live, sinr: 0 }, summarize(line(100, () => ({})))).title, /הפרעות/);
  assert.match(verdict({ ...live, dbm: -115 }, summarize(line(100, () => ({})))).title, /על הקצה/);
  assert.equal(verdict(live, summarize(line(100, () => ({})))).level, 'good');
  assert.equal(verdict(live, summarize(line(3, () => ({})))).level, 'wait');
});

test('ספק במפה: אינטרנט שבא והולך, חדר אחיד, ומפה אמינה', () => {
  const pt = (x, y, dbm, loss, id = 'a') => ({ x, y, dbm, loss, id, sd: 2, n: 8 });
  // המפה מהשטח: נקודה אחת עם אינטרנט, ולידה נקודה בלי
  assert.equal(mapDoubt([pt(5.7, 4.6, -95, 0), pt(5.2, 4.9, -99, 100), pt(3, 3.3, -99, 100), pt(0.5, 0.2, -99, 100)]).id, 'time');
  assert.equal(mapDoubt([{ ...pt(5.7, 4.6, -85, 0), n: 16 }, pt(5.2, 4.9, -99, 100), pt(3, 3.3, -99, 100), pt(0.5, 0.2, -109, 100)]), null);
  assert.equal(mapDoubt([pt(0, 0, -84, 0), pt(3, 1, -85, 0), pt(5, 4, -83, 0)]).id, 'flat');
  assert.equal(mapDoubt([pt(0, 0, -84, 0), pt(3, 1, -98, 0), pt(5, 4, -110, 0)]), null);
  assert.equal(mapDoubt([pt(0, 0, -84, 0), pt(3, 1, -98, 0, 'b'), pt(5, 4, -110, 0)]).id, 'cells');
});

test('מדידה חוזרת מתמזגת לממוצע משוקלל', () => {
  const list = [{ x: 1, y: 1, dbm: -90, loss: 0, ping: 40, jitter: 5, n: 8, sd: 1 }];
  const r = mergeSample(list, { x: 1.1, y: 1, dbm: -100, loss: 100, ping: null, jitter: null, n: 8, sd: 1 });
  assert.ok(r.merged && list.length === 1);
  assert.deepEqual([list[0].dbm, list[0].loss, list[0].n, list[0].sd], [-95, 50, 16, 5]);
  mergeSample(list, { x: 4, y: 4, dbm: -80, n: 8 });
  assert.equal(list.length, 2);
});
