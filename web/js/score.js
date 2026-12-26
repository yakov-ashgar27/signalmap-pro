/** ציון איכות משוקלל: עוצמה + Ping + Jitter + Packet Loss. */

/** טווחי dBm שימושיים לפי טכנולוגיה (קצה מת, קצה מצוין). */
export const RANGES = {
  wifi: [-90, -45],
  LTE: [-125, -80], // RSRP
  NR: [-125, -80], // SS-RSRP
  WCDMA: [-115, -70],
  TDSCDMA: [-115, -70],
  GSM: [-110, -65],
};

export const WEIGHTS = { signal: 0.4, ping: 0.2, jitter: 0.15, loss: 0.25 };

const clamp = (x) => Math.min(100, Math.max(0, x));
const logScale = (x, good, bad) => clamp(100 * (1 - Math.log(Math.max(x, good) / good) / Math.log(bad / good)));

export const rangeOf = (kind) => RANGES[kind] || RANGES.wifi;

/** חלקו של האות בציון כשאין העברת נתונים. */
const OFFLINE_CAP = 0.4;

export function signalScore(kind, dbm) {
  const [lo, hi] = rangeOf(kind);
  return clamp(((dbm - lo) / (hi - lo)) * 100);
}

/** SINR: עד 0dB האות טובע בהפרעות, ומ-20dB ומעלה הוא נקי. */
export const sinrScore = (db) => clamp((db / 20) * 100);

export const pingScore = (ms) => logScale(ms, 20, 600);
export const jitterScore = (ms) => logScale(ms, 3, 150);
export const lossScore = (pct) => clamp(100 * Math.exp(-pct / 8));

/**
 * רכיב שלא נמדד יוצא מהשקלול (המשקלים מנורמלים מחדש) ואינו מנוחש.
 * אובדן חבילות גם מכפיל את התוצאה: בלי חבילות אין חיבור, גם אם האות חזק.
 * בלי אינטרנט הציון נקבע מהאות לבדו ומוגבל ל-40. כך המפה עדיין מראה איפה הסיכוי
 * להתחבר טוב יותר, וכל נקודה שיש בה חיבור יציב נשארת מעליה.
 */
export function qualityScore({ kind, dbm, sinr, ping, jitter, loss }) {
  const parts = {};
  if (dbm != null) {
    // אות חזק עם הרבה הפרעות אינו אות טוב, ולכן בסלולר נכלל גם ה-SINR
    const s = signalScore(kind, dbm);
    parts.signal = sinr != null ? 0.6 * s + 0.4 * sinrScore(sinr) : s;
  }
  if (ping != null) parts.ping = pingScore(ping);
  if (jitter != null) parts.jitter = jitterScore(jitter);
  if (loss != null) parts.loss = lossScore(loss);
  let sum = 0;
  let weight = 0;
  for (const [k, v] of Object.entries(parts)) {
    sum += WEIGHTS[k] * v;
    weight += WEIGHTS[k];
  }
  if (!weight) return null;
  const base = sum / weight;
  return Math.round(clamp(Math.max(base * (1 - (loss ?? 0) / 100), OFFLINE_CAP * (parts.signal ?? 0))));
}

export function median(list) {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** pings: מערך של זמני תגובה; null = חבילה שאבדה. */
export function pingStats(pings) {
  if (!pings.length) return { ping: null, jitter: null, loss: null };
  const ok = pings.filter((p) => p != null);
  let diff = 0;
  for (let i = 1; i < ok.length; i++) diff += Math.abs(ok[i] - ok[i - 1]);
  return {
    ping: median(ok),
    jitter: ok.length > 1 ? diff / (ok.length - 1) : null,
    loss: Math.round(((pings.length - ok.length) / pings.length) * 1000) / 10,
  };
}

export function grade(score) {
  if (score == null) return { key: 'none', text: 'אין נתונים' };
  if (score >= 80) return { key: 'great', text: 'מצוינת' };
  if (score >= 60) return { key: 'good', text: 'טובה' };
  if (score >= 40) return { key: 'fair', text: 'בינונית' };
  if (score >= 20) return { key: 'weak', text: 'חלשה' };
  return { key: 'dead', text: 'כמעט מתה' };
}
