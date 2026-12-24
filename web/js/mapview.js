/** תצוגת המפה: שכבת חום, קווי גובה, דגימות, כוונת Best Spot וסמן מיקום. */
import { LUT, DIFF_LUT, idwField, bestSpot, nextSpot, coverage, contour, contourLevels, paintField, diffField } from './heatmap.js';
import { locateSource } from './locate.js';
import { rangeOf } from './score.js';

const PAD = 22;

export class MapView {
  layer = 'score';
  contours = true;
  target = null;
  walk = null;
  compare = null;

  constructor(canvas, onTap) {
    this.canvas = canvas;
    this.buffer = document.createElement('canvas');
    canvas.addEventListener('click', (e) => {
      const r = canvas.getBoundingClientRect();
      const p = this.toRoom(e.clientX - r.left, e.clientY - r.top);
      if (p) onTap(p, this.hit(e.clientX - r.left, e.clientY - r.top));
    });
    canvas.addEventListener('keydown', (e) => {
      const d = { ArrowLeft: [-0.25, 0], ArrowRight: [0.25, 0], ArrowUp: [0, -0.25], ArrowDown: [0, 0.25] }[e.key];
      if (!d || !this.map) return;
      e.preventDefault();
      const t = this.target || { x: this.map.w / 2, y: this.map.h / 2 };
      onTap({ x: Math.min(this.map.w, Math.max(0, t.x + d[0])), y: Math.min(this.map.h, Math.max(0, t.y + d[1])) }, null);
    });
    new ResizeObserver(() => this.draw()).observe(canvas.parentElement);
  }

  setMap(map) {
    this.map = map;
    this.recompute();
  }

  recompute() {
    const { map } = this;
    const pick = (key) => map.samples.filter((s) => s[key] != null).map((s) => ({ x: s.x, y: s.y, v: s[key] }));
    const field = (key) => { const p = pick(key); return p.length ? idwField(p, map.w, map.h) : null; };
    this.fields = { score: field('score'), dbm: field('dbm') };
    // המיטב נקבע תמיד לפי הציון המשוקלל, גם כשמוצגת שכבת העוצמה.
    this.best = this.fields.score && map.samples.length >= 3 ? bestSpot(this.fields.score) : null;
    this.next = this.fields.score ? nextSpot(this.fields.score) : null;
    this.coverage = this.fields.score ? coverage(this.fields.score) : 0;
    this.router = map.kind === 'wifi' ? locateSource(map.samples, map.w, map.h) : null;
    const other = this.compare?.samples.filter((s) => s.score != null).map((s) => ({ x: s.x, y: s.y, v: s.score }));
    this.diff = other?.length && this.fields.score ? diffField(this.fields.score, idwField(other, map.w, map.h)) : null;
    this.painted = null;
    this.draw();
  }

  get range() { return this.diff ? [-40, 40] : this.layer === 'score' ? [0, 100] : rangeOf(this.map.kind); }

  layout() {
    const { map } = this;
    const host = this.canvas.parentElement;
    const maxW = host.clientWidth;
    const maxH = Math.max(230, Math.min(innerHeight * (innerWidth >= 900 ? 0.66 : 0.5), 760));
    const s = Math.min((maxW - 2 * PAD) / map.w, (maxH - 2 * PAD) / map.h);
    return { s, w: map.w * s + 2 * PAD, h: map.h * s + 2 * PAD };
  }

  toRoom(px, py) {
    if (!this.map) return null;
    const { s } = this.layout();
    const x = (px - PAD) / s;
    const y = (py - PAD) / s;
    const slack = PAD / s;
    if (x < -slack || y < -slack || x > this.map.w + slack || y > this.map.h + slack) return null;
    return { x: Math.min(this.map.w, Math.max(0, x)), y: Math.min(this.map.h, Math.max(0, y)) };
  }

  hit(px, py) {
    const { s } = this.layout();
    let found = null;
    let near = 14;
    this.map.samples.forEach((p, i) => {
      const d = Math.hypot(PAD + p.x * s - px, PAD + p.y * s - py);
      if (d < near) { near = d; found = i; }
    });
    return found;
  }

  draw() {
    const { map, canvas } = this;
    if (!map || !canvas.parentElement.clientWidth) return;
    const dpr = Math.min(3, devicePixelRatio || 1);
    const { s, w, h } = this.layout();
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw; canvas.height = ph;
      canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
      this.painted = null;
    }
    const c = canvas.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.render(c, s, w, h, Math.min(dpr, 2));
  }

  render(c, s, w, h, quality) {
    const { map } = this;
    const rw = map.w * s;
    const rh = map.h * s;
    c.clearRect(0, 0, w, h);
    c.save();
    c.translate(PAD, PAD);
    c.fillStyle = '#0c0e11';
    c.fillRect(0, 0, rw, rh);

    const field = this.diff || this.fields[this.layer];
    if (field) {
      const key = `${!!this.diff}|${this.layer}|${rw}|${rh}|${quality}`;
      if (this.painted !== key) {
        this.buffer.width = Math.round(rw * quality);
        this.buffer.height = Math.round(rh * quality);
        const b = this.buffer.getContext('2d');
        b.putImageData(paintField(b.createImageData(this.buffer.width, this.buffer.height), field, this.range, this.diff ? DIFF_LUT : LUT), 0, 0);
        this.painted = key;
      }
      c.drawImage(this.buffer, 0, 0, rw, rh);
    }
    this.drawGrid(c, s, rw, rh, !!field);
    if (field && this.contours) this.drawContours(c, s, field);
    this.drawSamples(c, s);
    if (this.walk) this.drawWalk(c, s);
    if (this.router && !this.diff) this.drawRouter(c, s, rw, rh);
    if (this.best && !this.diff) this.drawBest(c, s, rw);
    if (this.target) this.drawTarget(c, s);
    c.restore();
  }

  drawGrid(c, s, rw, rh, over) {
    const { map } = this;
    const step = Math.max(map.w, map.h) > 16 ? 5 : Math.max(map.w, map.h) > 9 ? 2 : 1;
    c.lineWidth = 1;
    c.strokeStyle = over ? 'rgba(0,0,0,.16)' : 'rgba(255,255,255,.09)';
    c.fillStyle = '#929ca8';
    c.font = '11px Heebo, sans-serif';
    c.direction = 'ltr';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.beginPath();
    for (let x = 0; x <= map.w + 1e-6; x += step) {
      c.moveTo(x * s, 0); c.lineTo(x * s, rh);
      c.fillText(String(x), x * s, rh + 12);
    }
    for (let y = 0; y <= map.h + 1e-6; y += step) {
      c.moveTo(0, rh - y * s); c.lineTo(rw, rh - y * s);
      if (y > 0) c.fillText(String(y), -11, rh - y * s);
    }
    c.stroke();
    c.strokeStyle = '#59636f';
    c.lineWidth = 2;
    c.strokeRect(0, 0, rw, rh);
  }

  drawContours(c, s, field) {
    c.strokeStyle = 'rgba(10,12,14,.62)';
    c.lineWidth = 1.2;
    c.lineCap = 'round';
    for (const level of contourLevels(field)) {
      const seg = contour(field, level);
      if (!seg.length) continue;
      c.beginPath();
      for (const [a, b, x, y] of seg) { c.moveTo(a * s, b * s); c.lineTo(x * s, y * s); }
      c.stroke();
      // תווית במקטע שרחוק מהקירות
      const inner = seg.filter((q) => q[0] * s > 18 && q[0] * s < field.w * s - 18 && q[1] * s > 12 && q[1] * s < field.h * s - 12);
      if (inner.length > 8) {
        const q = inner[inner.length >> 1];
        this.label(c, String(Math.round(level)), q[0] * s, q[1] * s, 10);
      }
    }
  }

  label(c, text, x, y, size, weight = 600) {
    c.font = `${weight} ${size}px Heebo, sans-serif`;
    c.direction = 'ltr';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.lineWidth = 3;
    c.lineJoin = 'round';
    c.strokeStyle = 'rgba(10,12,14,.8)';
    c.strokeText(text, x, y);
    c.fillStyle = '#fff';
    c.fillText(text, x, y);
  }

  drawSamples(c, s) {
    for (const p of this.map.samples) {
      c.beginPath();
      c.arc(p.x * s, p.y * s, 4, 0, 7);
      c.fillStyle = '#fff';
      c.fill();
      c.lineWidth = 2;
      c.strokeStyle = '#0c0e11';
      c.stroke();
    }
  }

  drawWalk(c, s) {
    c.strokeStyle = '#7cc4ff';
    c.lineWidth = 3;
    c.setLineDash([2, 7]);
    c.lineCap = 'round';
    c.beginPath();
    this.walk.path.forEach((p, i) => (i ? c.lineTo(p.x * s, p.y * s) : c.moveTo(p.x * s, p.y * s)));
    c.stroke();
    c.setLineDash([]);
  }

  drawBest(c, s, rw) {
    const x = this.best.x * s;
    const y = this.best.y * s;
    for (const [color, width] of [['#0c0e11', 6], ['#fff', 2.5]]) {
      c.strokeStyle = color;
      c.lineWidth = width;
      c.lineCap = 'butt';
      c.beginPath();
      c.arc(x, y, 15, 0, 7);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { c.moveTo(x + dx * 10, y + dy * 10); c.lineTo(x + dx * 22, y + dy * 22); }
      c.stroke();
    }
    this.label(c, 'BEST', Math.min(rw - 20, Math.max(20, x)), y > 44 ? y - 31 : y + 32, 12, 700);
  }

  /** נתב מחוץ לחלל מסומן בקיר הקרוב אליו. */
  drawRouter(c, s, rw, rh) {
    const { x, y, radius, inside } = this.router;
    const px = Math.min(rw - 12, Math.max(12, x * s));
    const py = Math.min(rh - 12, Math.max(12, y * s));
    if (inside) {
      c.save();
      c.beginPath(); c.rect(0, 0, rw, rh); c.clip();
      c.beginPath(); c.arc(px, py, radius * s, 0, 7);
      c.setLineDash([5, 5]); c.strokeStyle = 'rgba(10,12,14,.8)'; c.lineWidth = 1.5; c.stroke();
      c.restore();
    }
    for (const [color, width] of [['#0c0e11', 6], ['#7cc4ff', 2.5]]) {
      c.strokeStyle = color; c.lineWidth = width; c.lineCap = 'round';
      c.beginPath();
      for (const r of [5, 10]) { c.moveTo(px + r * Math.cos(-2.4), py + 4 + r * Math.sin(-2.4)); c.arc(px, py + 4, r, -2.4, -0.74); }
      c.moveTo(px, py + 4); c.lineTo(px, py + 4.1);
      c.stroke();
    }
  }

  drawTarget(c, s) {
    const x = this.target.x * s;
    const y = this.target.y * s;
    c.beginPath();
    c.arc(x, y, 9, 0, 7);
    c.fillStyle = '#7cc4ff';
    c.fill();
    c.lineWidth = 3;
    c.strokeStyle = '#0c0e11';
    c.stroke();
  }

  /** תמונת PNG של המפה כפי שהיא מוצגת. */
  toBlob() { return new Promise((r) => this.canvas.toBlob(r, 'image/png')); }
}
