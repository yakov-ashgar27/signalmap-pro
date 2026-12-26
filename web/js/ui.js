/** עזרי DOM. כל טקסט נכנס כ-textContent, כי שמות רשתות הם קלט לא מהימן. */
export const $ = (s, root = document) => root.querySelector(s);
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') Object.assign(el.style, v);
    else if (k === 'class') el.className = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false && c !== ''));
  return el;
}

/** ערך טכני (מספר ויחידה) שנקרא משמאל לימין גם בתוך טקסט עברי. */
export const ltr = (text) => h('bdi', { dir: 'ltr', class: 'num' }, String(text));

let timer;
export function toast(text, kind = '') {
  const el = $('#toast');
  el.textContent = text;
  el.className = `show ${kind}`;
  clearTimeout(timer);
  timer = setTimeout(() => (el.className = ''), kind === 'bad' ? 6000 : 3500);
}

export async function busy(button, label, work) {
  const old = button.textContent;
  button.disabled = true;
  button.textContent = label;
  try {
    return await work((t) => (button.textContent = t));
  } catch (e) {
    toast(e.message || 'הפעולה נכשלה', 'bad');
  } finally {
    button.disabled = false;
    button.textContent = old;
  }
}

/** גרף קו חי על Canvas. null = חבילה שאבדה, ומסומן בתחתית. */
export function lineChart(canvas, values, { min, max, color, unit, gaps = false }) {
  const dpr = Math.min(3, devicePixelRatio || 1);
  const w = canvas.clientWidth;
  const hgt = canvas.clientHeight;
  if (!w) return;
  if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(hgt * dpr); }
  const c = canvas.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, hgt);
  c.font = '11px Heebo, sans-serif';
  c.direction = 'ltr';
  const left = 40, bottom = hgt - 8, top = 10;
  const y = (v) => bottom - ((Math.min(max, Math.max(min, v)) - min) / (max - min)) * (bottom - top);
  const x = (i) => left + (i / 119) * (w - left - 6);
  c.strokeStyle = '#2d343d';
  c.fillStyle = '#929ca8';
  c.lineWidth = 1;
  c.textAlign = 'right';
  c.textBaseline = 'middle';
  for (const v of [min, (min + max) / 2, max]) {
    c.beginPath(); c.moveTo(left, y(v)); c.lineTo(w, y(v)); c.stroke();
    c.fillText(String(Math.round(v)), left - 6, y(v));
  }
  const start = 120 - values.length;
  c.strokeStyle = color;
  c.lineWidth = 2;
  c.lineJoin = 'round';
  c.beginPath();
  let pen = false;
  let last = null;
  values.forEach((v, i) => {
    if (v == null) { pen = false; return; }
    if (pen) c.lineTo(x(start + i), y(v)); else c.moveTo(x(start + i), y(v));
    pen = true;
    last = [x(start + i), y(v)];
  });
  c.stroke();
  if (gaps) {
    c.fillStyle = '#ff6b5e';
    values.forEach((v, i) => { if (v == null) c.fillRect(x(start + i) - 1, bottom - 8, 2, 8); });
  }
  if (last) { c.fillStyle = color; c.beginPath(); c.arc(last[0], last[1], 3.5, 0, 7); c.fill(); }
  const known = values.filter((v) => v != null);
  canvas.setAttribute('aria-label', known.length ? `ערך אחרון ${known.at(-1)} ${unit}` : 'אין נתונים');
}
