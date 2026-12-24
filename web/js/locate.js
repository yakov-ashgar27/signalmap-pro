/** איתור מקור האות: כיוון (סיבוב הגוף) ומיקום משוער (מודל דעיכה). קוד טהור. */

/** רגרסיה ליניארית של y לפי x. */
function line(xs, ys) {
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) { sxx += (xs[i] - mx) ** 2; sxy += (xs[i] - mx) * (ys[i] - my); }
  const b = sxx ? sxy / sxx : 0;
  return { a: my - b * mx, b };
}

/**
 * מיקום הנתב לפי log-distance path loss: ‏dBm = A - 10·n·log10(d).
 * לכל מיקום אפשרי ברשת מותאמים A ו-n, ונבחר זה שמסביר הכי טוב את המדידות.
 * מחזיר null כשהנתונים אינם מכריעים: עדיף בלי תשובה מאשר ניחוש.
 */
export function locateSource(samples, w, h, { margin = 4, step = 0.2 } = {}) {
  const pts = samples.filter((s) => s.dbm != null);
  if (pts.length < 6 || new Set(pts.map((s) => s.id)).size > 1) return null;
  const ys = pts.map((s) => s.dbm);
  const mean = ys.reduce((a, b) => a + b, 0) / ys.length;
  const total = ys.reduce((a, y) => a + (y - mean) ** 2, 0);
  if (total / ys.length < 4) return null; // פחות מ-2dB סטיית תקן: אין מה להתאים
  const tried = [];
  let best = null;
  for (let y = -margin; y <= h + margin + 1e-9; y += step) {
    for (let x = -margin; x <= w + margin + 1e-9; x += step) {
      const xs = pts.map((s) => -10 * Math.log10(Math.max(0.4, Math.hypot(s.x - x, s.y - y))));
      const { a, b } = line(xs, ys);
      if (b < 1.2 || b > 6) continue; // מקדם דעיכה לא פיזיקלי
      const sse = pts.reduce((sum, s, i) => sum + (s.dbm - a - b * xs[i]) ** 2, 0);
      tried.push([x, y, sse]);
      if (!best || sse < best.sse) best = { x, y, sse, n: b };
    }
  }
  if (!best) return null;
  const fit = 1 - best.sse / total;
  // אי-ודאות: פיזור כל המיקומים שמסבירים את הנתונים כמעט באותה מידה
  const limit = best.sse * (1 + 4 / Math.max(1, pts.length - 4)) + 0.5 * pts.length * 0.5;
  const close = tried.filter((t) => t[2] <= limit);
  const radius = Math.max(0.5, Math.sqrt(close.reduce((s, t) => s + (t[0] - best.x) ** 2 + (t[1] - best.y) ** 2, 0) / close.length));
  if (fit < 0.6 || radius > Math.max(w, h) * 0.6) return null;
  return { x: best.x, y: best.y, radius, fit, n: best.n, inside: best.x >= 0 && best.x <= w && best.y >= 0 && best.y <= h };
}

export const BINS = 24;

/**
 * כיוון המקור מסיבוב במקום. הגוף מחליש את האות שמגיע מאחור, ולכן נוצר גל
 * קוסינוס אחד בסיבוב: ‏dBm(θ) = a + b·cos θ + c·sin θ.
 * @param bins מערך BINS של {sum, n}
 */
export function direction(bins) {
  const pts = bins.map((b, i) => b.n && { t: ((i + 0.5) / bins.length) * 2 * Math.PI, v: b.sum / b.n }).filter(Boolean);
  const coverage = pts.length / bins.length;
  if (coverage < 0.7) return { coverage, ready: false };
  // משוואות נורמליות 3x3 בשיטת גאוס
  const M = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
  for (const { t, v } of pts) {
    const r = [1, Math.cos(t), Math.sin(t), v];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 4; j++) M[i][j] += r[i] * r[j];
  }
  for (let i = 0; i < 3; i++) {
    for (let k = 0; k < 3; k++) {
      if (k === i) continue;
      const f = M[k][i] / M[i][i];
      for (let j = i; j < 4; j++) M[k][j] -= f * M[i][j];
    }
  }
  const [a, b, c] = M.map((row, i) => row[3] / row[i]);
  const mean = pts.reduce((s, p) => s + p.v, 0) / pts.length;
  const total = pts.reduce((s, p) => s + (p.v - mean) ** 2, 0);
  const sse = pts.reduce((s, p) => s + (p.v - a - b * Math.cos(p.t) - c * Math.sin(p.t)) ** 2, 0);
  const swing = 2 * Math.hypot(b, c);
  const fit = total ? 1 - sse / total : 0;
  return { coverage, ready: true, clear: swing >= 3 && fit >= 0.4, heading: ((Math.atan2(c, b) * 180) / Math.PI + 360) % 360, swing, fit };
}
