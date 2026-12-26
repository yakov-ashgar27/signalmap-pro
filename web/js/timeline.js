/**
 * ניתוח החיבור לאורך זמן. מדידה רגעית לא מבדילה בין מקום גרוע לבין חיבור שבא והולך;
 * ציר זמן כן. קוד טהור: רשומה = {t, on, dbm, id, band, ms, sinr, kind}, ‏on=true/false/null.
 */
import { median, rangeOf } from './score.js';

const sd = (v) => {
  if (v.length < 2) return 0;
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1));
};

/** סיכום: זמן מחובר, ניתוקים, ופילוח לפי אנטנה. רווח ארוך ברישום אינו נספר כזמן. */
export function summarize(log, maxGap = 30000) {
  const out = { minutes: 0, uptime: null, drops: 0, longest: 0, cells: [], switches: 0, n: log.length };
  if (log.length < 2) return out;
  let up = 0, down = 0, run = 0;
  const cells = new Map();
  let last = null;
  log.forEach((p, i) => {
    const dt = i + 1 < log.length ? Math.min(maxGap, log[i + 1].t - p.t) : 0;
    if (p.on === true) { up += dt; run = 0; }
    if (p.on === false) {
      if (!run && i && log[i - 1].on === true) out.drops++;
      down += dt;
      run += dt;
      out.longest = Math.max(out.longest, run);
    }
    if (p.id != null) {
      if (last != null && last !== p.id) out.switches++;
      last = p.id;
      const c = cells.get(p.id) || { id: p.id, band: p.band, kind: p.kind, time: 0, up: 0, known: 0, dbm: [] };
      c.time += dt;
      if (p.on != null) { c.known += dt; if (p.on) c.up += dt; }
      if (p.dbm != null) c.dbm.push(p.dbm);
      cells.set(p.id, c);
    }
  });
  const known = up + down;
  out.minutes = known / 60000;
  out.uptime = known ? Math.round((up / known) * 100) : null;
  const total = [...cells.values()].reduce((s, c) => s + c.time, 0) || 1;
  out.cells = [...cells.values()].map((c) => ({ id: c.id, band: c.band, kind: c.kind, share: Math.round((c.time / total) * 100), uptime: c.known ? Math.round((c.up / c.known) * 100) : null, seconds: c.known / 1000, dbm: median(c.dbm) }))
    .sort((a, b) => b.share - a.share);
  const all = log.filter((p) => p.dbm != null).map((p) => p.dbm);
  out.swing = all.length > 5 ? Math.round(quantile(all, 0.9) - quantile(all, 0.1)) : 0;
  return out;
}

function quantile(v, q) {
  const s = [...v].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
}

const dB = (v) => `\u2066${Math.round(v)} dBm\u2069`;
const cellName = (c) => (c.kind === 'wifi' ? `${c.band}GHz` : `Band ${c.band ?? '?'}`);

/**
 * מסקנה אחת במילים פשוטות, מהגורם המכריע לפחות מכריע.
 * live: המצב כרגע {kind, dbm, sinr, ping, jitter, loss, net}; sum: תוצאת summarize.
 */
export function verdict(live, sum) {
  const find = { type: 'find', label: 'חיפוש נקודה טובה' };
  const cell = { type: 'settings', panel: 'cell', label: 'להגדרות סלולר' };
  if (sum.minutes < 0.3) return { level: 'wait', title: 'בודק את החיבור…', why: 'צריך כעשרים שניות של מדידה כדי לומר משהו אמין.' };

  const solid = sum.cells.filter((c) => c.seconds >= 20 && c.uptime != null);
  const good = solid.filter((c) => c.uptime >= 90).sort((a, b) => b.share - a.share)[0];
  const bad = solid.filter((c) => c.uptime <= 60).sort((a, b) => a.uptime - b.uptime)[0];
  if (good && bad && live.kind !== 'wifi') {
    const sameBand = good.band === bad.band;
    return { level: 'bad', title: 'הטלפון קופץ לאנטנה שלא עובדת טוב', id: 'hops',
      why: `באנטנה אחת (${cellName(good)}) היה אינטרנט ${good.uptime}% מהזמן, ובאחרת (${cellName(bad)}) רק ${bad.uptime}%. ${sameBand ? 'הזזת הטלפון לצד אחר של החדר עשויה לגרום לו להעדיף את האנטנה הטובה.' : 'אם הטלפון מאפשר, קיבוע סוג הרשת בהגדרות (למשל רק 4G) עשוי למנוע את הקפיצה.'}`,
      actions: [cell, find] };
  }
  if (sum.uptime != null && sum.uptime < 90 && sum.drops >= 1) {
    const weak = live.dbm != null && live.dbm <= rangeOf(live.kind)[0] + 20;
    return { level: 'bad', title: `החיבור מתנתק ${sum.drops === 1 ? 'מדי פעם' : 'שוב ושוב'}`,
      why: `היה אינטרנט ${sum.uptime}% מהזמן, עם ${sum.drops === 1 ? 'ניתוק אחד' : `${sum.drops} ניתוקים`}. ${weak ? `האות חלש (${dB(live.dbm)}), ולכן כדאי לחפש נקודה עם אות חזק יותר.` : 'האות עצמו לא חלש, ולכן כנראה מדובר בעומס או בתקלה ברשת, ולא במקום שבו נמצאים.'}`,
      actions: weak ? [find] : [{ type: 'settings', panel: 'airplane', label: 'להתחבר מחדש' }, find] };
  }
  if (live.sinr != null && live.sinr < 3 && live.dbm != null) {
    return { level: 'fair', title: 'יש אות, אבל הוא מלא הפרעות', id: 'sinr', why: `העוצמה ${dB(live.dbm)}, אבל הרעש חזק כמעט כמוה. זה מאט את הגלישה. סיבוב הטלפון או תזוזה קטנה עשויים לעזור.`, actions: [find] };
  }
  if (live.dbm != null && live.dbm <= rangeOf(live.kind)[0] + 15) {
    return { level: 'fair', title: 'מחובר, אבל על הקצה', id: 'cellweak', why: `האות חלש (${dB(live.dbm)}), והחיבור עלול ליפול. כדאי למצוא נקודה טובה יותר לפני שזה קורה.`, actions: [find] };
  }
  if ((live.ping ?? 0) > 250 || (live.jitter ?? 0) > 100) {
    return { level: 'fair', title: 'מחובר, אבל איטי', why: `התגובה לוקחת ${Math.round(live.ping)}ms אף שהאות סביר. בדרך כלל זה עומס ברשת או אפליקציה שמורידה ברקע.`, actions: [{ type: 'shield', label: 'להגביל תעבורת רקע' }] };
  }
  return { level: 'good', title: 'החיבור תקין', why: sum.minutes >= 2 ? `היה אינטרנט ${sum.uptime}% מהזמן ב-${Math.round(sum.minutes)} הדקות האחרונות.` : 'אם הבעיה מופיעה רק לפעמים, כדאי להפעיל מעקב ולחזור אחרי כמה דקות.' };
}

/**
 * האם המפה באמת משווה מקומות, או שהיא מצלמת שינויים בזמן?
 * מחזיר null כשהיא אמינה, או הסבר קצר כשלא.
 */
export function mapDoubt(samples) {
  if (samples.length < 3) return null;
  const off = samples.filter((s) => s.loss === 100);
  const on = samples.filter((s) => s.loss != null && s.loss < 100);
  // נקודה טובה שנמדדה פעמיים עם חיבור יציב כבר הוכיחה את עצמה
  const proven = on.some((s) => s.n >= 16 && s.loss <= 20);
  if (off.length && on.length && !proven) {
    const near = on.some((a) => off.some((b) => Math.hypot(a.x - b.x, a.y - b.y) < 1));
    if (near || on.length === 1) return { id: 'time', title: 'החיבור בא והולך, ולא בטוח שזה בגלל המקום', why: `${on.length === 1 ? 'בנקודה אחת' : `ב-${on.length} נקודות`} היה אינטרנט, ${off.length === 1 ? 'ובנקודה אחת' : `וב-${off.length} נקודות`} לא${near ? ', גם במרחק של פחות ממטר' : ''}. מודדים שוב את הנקודה הטובה: אם גם הפעם יהיה בה אינטרנט, אפשר לסמוך עליה.` };
  }
  const cells = new Set(samples.map((s) => s.id).filter((x) => x != null));
  const dbm = samples.filter((s) => s.dbm != null);
  if (dbm.length >= 3) {
    const spread = sd(dbm.map((s) => s.dbm));
    const noise = Math.max(2, median(dbm.map((s) => s.sd ?? 3)));
    if (spread < noise * 1.3) return { id: 'flat', title: 'המקום בחדר כמעט לא משנה', why: `ההבדלים בין הנקודות קטנים מהתנודות של האות עצמו. כדאי לנסות מקום אחר לגמרי: ליד חלון, בחוץ או גבוה יותר.` };
  }
  if (cells.size > 1) return { id: 'cells', title: `הדגימות נמדדו מול ${cells.size} אנטנות`, why: 'חלק מההבדלים במפה נובעים מהחלפת אנטנה ולא מהמקום.' };
  return null;
}

/** שתי מדידות באותו מקום הופכות לאחת, כדי שמדידה חוזרת תתקן ולא תוסיף סתירה. */
export function mergeSample(samples, s, radius = 0.35) {
  const i = samples.findIndex((p) => Math.hypot(p.x - s.x, p.y - s.y) <= radius && p.dbm != null === (s.dbm != null));
  if (i < 0) { samples.push(s); return { merged: false, sample: s }; }
  const p = samples[i];
  const w = p.n + s.n;
  const mix = (k) => (p[k] == null ? s[k] : s[k] == null ? p[k] : (p[k] * p.n + s[k] * s.n) / w);
  const change = p.dbm != null && s.dbm != null ? Math.abs(p.dbm - s.dbm) / 2 : 0;
  const m = { ...s, x: p.x, y: p.y, n: w, sd: Math.max(p.sd ?? 0, s.sd ?? 0, change) };
  for (const k of ['dbm', 'ping', 'jitter', 'loss', 'sinr']) m[k] = mix(k) == null ? null : Math.round(mix(k) * 10) / 10;
  samples[i] = m;
  return { merged: true, sample: m, before: p };
}
