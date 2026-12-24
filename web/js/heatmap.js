/**
 * SignalMap Pro - מנוע מפת החום.
 * פונקציות טהורות (ללא DOM) למעט paintField, ולכן ניתנות לבדיקה ב-Node.
 * כל הקואורדינטות במטרים; הראשית בפינה השמאלית-עליונה.
 */

// ---------- סקאלת צבע: 1024 גוונים, אינטרפולציה ב-OKLab ----------

const STOPS = [
  [0.0, '#5c0612'], // אדום עמוק - אזור מת
  [0.2, '#c81e1e'],
  [0.4, '#f27a14'], // כתום
  [0.58, '#fbd021'], // צהוב
  [0.76, '#a3dc2b'], // ליים
  [1.0, '#049a63'], // ירוק אזמרגד
];

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

function hexToOklab(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = toLinear(((n >> 16) & 255) / 255);
  const g = toLinear(((n >> 8) & 255) / 255);
  const b = toLinear((n & 255) / 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToRgb([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return rgb.map((c) => Math.round(255 * Math.min(1, Math.max(0, toGamma(Math.min(1, Math.max(0, c)))))));
}

export function buildLUT(size = 1024, stops = STOPS) {
  const lab = stops.map(([p, hex]) => [p, hexToOklab(hex)]);
  const lut = new Uint8ClampedArray(size * 3);
  for (let i = 0; i < size; i++) {
    const t = i / (size - 1);
    let k = 0;
    while (k < lab.length - 2 && t > lab[k + 1][0]) k++;
    const [p0, c0] = lab[k];
    const [p1, c1] = lab[k + 1];
    const f = (t - p0) / (p1 - p0);
    lut.set(oklabToRgb(c0.map((v, j) => v + (c1[j] - v) * f)), i * 3);
  }
  return lut;
}

export const LUT = buildLUT(1024);

/** השוואה: סגול = הורע, אפור = ללא שינוי, תכלת = השתפר. נבדל בכוונה מסקאלת העוצמה. */
export const DIFF_LUT = buildLUT(1024, [[0, '#c04be0'], [0.25, '#7d4a90'], [0.5, '#30363e'], [0.75, '#2f7f9e'], [1, '#5fe0ff']]);

/** הפרש בין שני שדות באותו חלל, עם סיכום. */
export function diffField(now, before) {
  const v = now.v.map((x, i) => x - before.v[i]);
  const d = now.d.map((x, i) => Math.max(x, before.d[i]));
  let sum = 0, better = 0, worse = 0;
  for (const x of v) { sum += x; if (x > 3) better++; else if (x < -3) worse++; }
  return { ...now, v, d, mean: sum / v.length, better: Math.round((better / v.length) * 100), worse: Math.round((worse / v.length) * 100) };
}

export function colorAt(t, lut = LUT) {
  const n = lut.length / 3;
  const i = Math.round(Math.min(1, Math.max(0, t)) * (n - 1)) * 3;
  return `rgb(${lut[i]}, ${lut[i + 1]}, ${lut[i + 2]})`;
}

// ---------- אינטרפולציה מרחבית (IDW) ----------

/** גודל רשת מתאים לחלל: ‎longest‎ צמתים לאורך הצלע הארוכה. */
export function gridSize(w, h, longest = 96) {
  const step = Math.max(w, h) / (longest - 1);
  return { nx: Math.max(8, Math.round(w / step) + 1), ny: Math.max(8, Math.round(h / step) + 1) };
}

/**
 * Inverse Distance Weighting.
 * @param samples [{x, y, v}]
 * @param smooth  רדיוס החלקה במטרים: מונע "דקירות" סביב כל נקודה ומרכך רעש מדידה.
 * @returns {{v: Float32Array, d: Float32Array, nx, ny, w, h}} v=ערך, d=מרחק לדגימה הקרובה
 */
export function idwField(samples, w, h, { power = 2.4, smooth = 0.25, longest = 96 } = {}) {
  const { nx, ny } = gridSize(w, h, longest);
  const v = new Float32Array(nx * ny);
  const d = new Float32Array(nx * ny);
  const s2 = smooth * smooth;
  const half = power / 2;
  for (let j = 0; j < ny; j++) {
    const y = (j / (ny - 1)) * h;
    for (let i = 0; i < nx; i++) {
      const x = (i / (nx - 1)) * w;
      let sum = 0;
      let total = 0;
      let near = Infinity;
      for (const p of samples) {
        const d2 = (p.x - x) ** 2 + (p.y - y) ** 2;
        if (d2 < near) near = d2;
        const weight = 1 / (d2 + s2) ** half;
        sum += weight * p.v;
        total += weight;
      }
      const k = j * nx + i;
      v[k] = total ? sum / total : NaN;
      d[k] = Math.sqrt(near);
    }
  }
  return { v, d, nx, ny, w, h };
}

/** דגימה בילינארית של השדה בנקודה (x,y) במטרים. */
export function sampleField(field, x, y, key = 'v') {
  const { nx, ny, w, h } = field;
  const a = field[key];
  const gx = Math.min(nx - 1, Math.max(0, (x / w) * (nx - 1)));
  const gy = Math.min(ny - 1, Math.max(0, (y / h) * (ny - 1)));
  const i = Math.min(nx - 2, Math.floor(gx));
  const j = Math.min(ny - 2, Math.floor(gy));
  const fx = gx - i;
  const fy = gy - j;
  const k = j * nx + i;
  return (a[k] * (1 - fx) + a[k + 1] * fx) * (1 - fy) + (a[k + nx] * (1 - fx) + a[k + nx + 1] * fx) * fy;
}

// ---------- Best Spot והנקודה הבאה למדידה ----------

/**
 * הנקודה הטובה ביותר. אזורים רחוקים ממדידה אמיתית נקנסים, כדי שלא נמליץ
 * על מקום שאיש לא מדד בו.
 */
export function bestSpot(field, { penaltyPerMeter = 0.08, trusted = 0.5 } = {}) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const x of field.v) {
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  if (!Number.isFinite(hi)) return null;
  const unit = Math.max(hi - lo, 1e-6) * penaltyPerMeter;
  let best = -Infinity;
  let at = 0;
  for (let k = 0; k < field.v.length; k++) {
    const s = field.v[k] - unit * Math.max(0, field.d[k] - trusted);
    if (s > best) {
      best = s;
      at = k;
    }
  }
  return pointAt(field, at);
}

/** הנקודה הרחוקה ביותר מכל דגימה: שם מדידה נוספת תתרום הכי הרבה. */
export function nextSpot(field) {
  // לא בצמוד לקיר: שם אי אפשר לעמוד עם המכשיר
  const mx = Math.min(0.4, field.w / 4);
  const my = Math.min(0.4, field.h / 4);
  let best = null;
  for (let k = 0; k < field.d.length; k++) {
    if (best && field.d[k] <= best.d) continue;
    const p = pointAt(field, k);
    if (p.x >= mx && p.x <= field.w - mx && p.y >= my && p.y <= field.h - my) best = p;
  }
  return best;
}

function pointAt(field, k) {
  const i = k % field.nx;
  const j = Math.floor(k / field.nx);
  return {
    x: (i / (field.nx - 1)) * field.w,
    y: (j / (field.ny - 1)) * field.h,
    v: field.v[k],
    d: field.d[k],
  };
}

/** אחוז השטח שנמצא במרחק reach מטרים לכל היותר מדגימה. */
export function coverage(field, reach = 1) {
  let n = 0;
  for (const d of field.d) if (d <= reach) n++;
  return Math.round((n / field.d.length) * 100);
}

// ---------- קווי גובה (Marching Squares) ----------

/** מחזיר מקטעים [x1,y1,x2,y2] במטרים עבור רמה אחת. */
export function contour(field, level) {
  const { v, nx, ny, w, h } = field;
  const sx = w / (nx - 1);
  const sy = h / (ny - 1);
  const out = [];
  const cut = (a, b) => (level - a) / (b - a);
  for (let j = 0; j < ny - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const k = j * nx + i;
      const tl = v[k];
      const tr = v[k + 1];
      const br = v[k + nx + 1];
      const bl = v[k + nx];
      const code = (tl >= level ? 8 : 0) | (tr >= level ? 4 : 0) | (br >= level ? 2 : 0) | (bl >= level ? 1 : 0);
      if (code === 0 || code === 15) continue;
      const T = () => [(i + cut(tl, tr)) * sx, j * sy];
      const R = () => [(i + 1) * sx, (j + cut(tr, br)) * sy];
      const B = () => [(i + cut(bl, br)) * sx, (j + 1) * sy];
      const L = () => [i * sx, (j + cut(tl, bl)) * sy];
      const add = (p, q) => out.push([...p, ...q]);
      const center = (tl + tr + br + bl) / 4 >= level;
      switch (code) {
        case 1: case 14: add(L(), B()); break;
        case 2: case 13: add(B(), R()); break;
        case 3: case 12: add(L(), R()); break;
        case 4: case 11: add(T(), R()); break;
        case 6: case 9: add(T(), B()); break;
        case 7: case 8: add(L(), T()); break;
        case 5: // אוכף: tr ו-bl מעל הסף
          if (center) { add(L(), T()); add(B(), R()); } else { add(T(), R()); add(L(), B()); }
          break;
        case 10: // אוכף: tl ו-br מעל הסף
          if (center) { add(T(), R()); add(L(), B()); } else { add(L(), T()); add(B(), R()); }
          break;
      }
    }
  }
  return out;
}

/** רמות עגולות (1/2/5×10^n) בתוך טווח הערכים בפועל. */
export function contourLevels(field, target = 6) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const x of field.v) {
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  const span = hi - lo;
  if (!(span > 0.5)) return [];
  const raw = span / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw));
  const levels = [];
  for (let l = Math.ceil(lo / step) * step; l < hi; l += step) if (l > lo) levels.push(l);
  return levels;
}

// ---------- ציור ----------

/**
 * צובע כל פיקסל לפי ערך מוחלק (בילינארי) וטבלת 1024 הגוונים.
 * אזורים רחוקים ממדידה דוהים, כדי להבדיל בין מדידה להשערה.
 */
export function paintField(image, field, [lo, hi], lut = LUT) {
  const { width, height, data } = image;
  const { v, d, nx, ny } = field;
  const n = lut.length / 3 - 1;
  const scale = n / (hi - lo);
  for (let py = 0, o = 0; py < height; py++) {
    const gy = (py / Math.max(1, height - 1)) * (ny - 1);
    const j = Math.min(ny - 2, gy | 0);
    const fy = gy - j;
    for (let px = 0; px < width; px++, o += 4) {
      const gx = (px / Math.max(1, width - 1)) * (nx - 1);
      const i = Math.min(nx - 2, gx | 0);
      const fx = gx - i;
      const k = j * nx + i;
      const a = (1 - fx) * (1 - fy);
      const b = fx * (1 - fy);
      const c = (1 - fx) * fy;
      const e = fx * fy;
      const value = v[k] * a + v[k + 1] * b + v[k + nx] * c + v[k + nx + 1] * e;
      const dist = d[k] * a + d[k + 1] * b + d[k + nx] * c + d[k + nx + 1] * e;
      const t = Math.min(n, Math.max(0, Math.round((value - lo) * scale))) * 3;
      data[o] = lut[t];
      data[o + 1] = lut[t + 1];
      data[o + 2] = lut[t + 2];
      const fade = Math.min(1, Math.max(0, (dist - 1.2) / 2));
      data[o + 3] = 255 * (1 - 0.65 * fade);
    }
  }
  return image;
}

// ---------- הליכה רציפה ----------

/**
 * פיזור קריאות לאורך קטע הליכה ישר. אין GPS שמדייק בתוך חדר, ולכן המשתמש
 * מקיש על המפה בתחילת הקטע ובסופו, והקריאות מתפזרות ביניהם לפי זמן.
 * קריאות סמוכות מאוחדות לתאים באורך spacing.
 * @returns [{x, y, readings: [...]}]
 */
export function distributeWalk(from, to, readings, spacing = 0.5) {
  const span = to.t - from.t;
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  if (span <= 0) return [];
  const bins = Math.max(1, Math.round(length / spacing));
  const groups = Array.from({ length: bins }, () => []);
  for (const r of readings) {
    const f = (r.t - from.t) / span;
    if (f < 0 || f > 1) continue;
    groups[Math.min(bins - 1, Math.floor(f * bins))].push(r);
  }
  return groups
    .map((g, i) => {
      const f = (i + 0.5) / bins;
      return { x: from.x + (to.x - from.x) * f, y: from.y + (to.y - from.y) * f, readings: g };
    })
    .filter((g) => g.readings.length);
}
