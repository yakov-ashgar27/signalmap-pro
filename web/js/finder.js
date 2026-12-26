/** מסך האיתור: סונאר (צליל ורטט לפי עוצמה) ומכ"ם כיוון (סיבוב במקום). */
import { $, h, ltr, toast } from './ui.js';
import { colorAt } from './heatmap.js';
import { signalScore } from './score.js';
import { BINS, direction } from './locate.js';

const emptyBins = () => Array.from({ length: BINS }, () => ({ sum: 0, n: 0 }));

export class Finder {
  open = false;
  sound = false;
  radar = false;
  peak = null;
  heading = null;
  bins = emptyBins();

  /** read() מחזירה {kind, dbm, score}: קריאה עדכנית מהמכשיר. */
  constructor(read, platform) {
    this.read = read;
    this.platform = platform;
    this.onOrientation = (e) => {
      const deg = e.webkitCompassHeading ?? (e.absolute && e.alpha != null ? 360 - e.alpha : null);
      if (deg != null) this.heading = (deg + 360) % 360;
    };
    $('#sonar').onclick = () => this.setSound(!this.sound);
    $('#peak-reset').onclick = () => { this.peak = null; this.render(); };
    $('#radar-go').onclick = () => this.toggleRadar();
  }

  show() { this.open = true; this.render(); this.loop(); }
  hide() { this.open = false; this.setSound(false); this.stopRadar(); }

  async loop() {
    if (this.running) return;
    this.running = true;
    while (this.open) {
      const t0 = performance.now();
      if (!document.hidden) {
        const r = await this.read().catch(() => null);
        if (r && this.open) this.take(r);
      }
      await new Promise((ok) => setTimeout(ok, Math.max(60, 350 - (performance.now() - t0))));
    }
    this.running = false;
  }

  take(r) {
    const usesSignal = r.dbm != null;
    const raw = usesSignal ? r.dbm : r.score;
    if (raw == null) { this.now = null; return this.render(); }
    const source = `${usesSignal}|${r.kind}`;
    if (this.source !== source) { this.source = source; this.now = null; this.peak = null; this.bins = emptyBins(); }
    this.unit = usesSignal ? 'dBm' : 'ציון';
    this.now = this.now == null ? raw : this.now + (raw - this.now) * 0.5; // החלקה קלה נגד רעש
    this.level = (usesSignal ? signalScore(r.kind, this.now) : this.now) / 100;
    if (this.peak == null || this.now > this.peak + 0.5) {
      if (this.peak != null && this.sound) navigator.vibrate?.(60);
      this.peak = this.now;
    }
    if (this.radar && this.platform.heading) this.heading = this.platform.heading();
    if (this.radar && this.heading != null && usesSignal) {
      const b = this.bins[Math.floor((this.heading / 360) * BINS) % BINS];
      b.sum += raw;
      b.n++;
      if (this.bins.every((x) => x.n)) this.finishRadar();
    }
    this.render();
  }

  // ---------------------------------------------------------------- סונאר

  setSound(on) {
    this.sound = on;
    $('#sonar').textContent = on ? 'עצירת הצליל' : 'הפעלת הצליל';
    $('#sonar').setAttribute('aria-pressed', on);
    clearTimeout(this.beepTimer);
    if (!on) return;
    this.audio ||= new (window.AudioContext || window.webkitAudioContext)();
    this.audio.resume();
    this.beep();
  }

  /** כמו מונה גייגר: אות חזק = צפצופים צפופים וגבוהים. */
  beep() {
    if (!this.sound) return;
    if (this.now != null && !document.hidden) {
      const { audio: a } = this;
      const osc = a.createOscillator();
      const gain = a.createGain();
      osc.frequency.value = 220 * 2 ** (this.level * 2.4);
      gain.gain.setValueAtTime(0.0001, a.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.25, a.currentTime + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + 0.07);
      osc.connect(gain).connect(a.destination);
      osc.start();
      osc.stop(a.currentTime + 0.08);
    }
    this.beepTimer = setTimeout(() => this.beep(), 950 - 850 * (this.level ?? 0));
  }

  /** שני צלילים עולים ורטט: האינטרנט חזר. הדפדפן מתיר צליל רק אחרי מגע ראשון במסך. */
  chime() {
    navigator.vibrate?.([200, 100, 200]);
    try {
      this.audio ||= new (window.AudioContext || window.webkitAudioContext)();
      this.audio.resume();
      const t = this.audio.currentTime;
      for (const [at, hz] of [[0, 660], [0.18, 990]]) {
        const osc = this.audio.createOscillator();
        const gain = this.audio.createGain();
        osc.frequency.value = hz;
        gain.gain.setValueAtTime(0.3, t + at);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.3);
        osc.connect(gain).connect(this.audio.destination);
        osc.start(t + at);
        osc.stop(t + at + 0.32);
      }
    } catch { /* בלי צליל: ההודעה והרטט מספיקים */ }
  }

  // ---------------------------------------------------------------- מכ"ם

  async toggleRadar() {
    if (this.radar) return this.stopRadar();
    if (this.unit !== 'dBm') return toast('המכ"ם צריך עוצמת אות אמיתית (dBm), ולכן הוא פועל באפליקציית האנדרואיד.', 'bad');
    if (!this.platform.heading) {
      const D = window.DeviceOrientationEvent;
      if (D?.requestPermission && (await D.requestPermission().catch(() => 'denied')) !== 'granted') return toast('בלי הרשאה למצפן אי אפשר למדוד כיוון.', 'bad');
      this.heading = null;
      for (const k of ['deviceorientationabsolute', 'deviceorientation']) addEventListener(k, this.onOrientation);
      setTimeout(() => { if (this.radar && this.heading == null) { this.stopRadar(); toast('לא נמצא מצפן במכשיר הזה.', 'bad'); } }, 2500);
    }
    this.bins = emptyBins();
    this.result = null;
    this.radar = true;
    this.render();
  }

  stopRadar() {
    for (const k of ['deviceorientationabsolute', 'deviceorientation']) removeEventListener(k, this.onOrientation);
    if (this.radar) this.result = direction(this.bins);
    this.radar = false;
    if (this.open) this.render();
  }

  finishRadar() { navigator.vibrate?.([80, 60, 80]); this.stopRadar(); }

  // ---------------------------------------------------------------- תצוגה

  render() {
    const gap = this.now == null ? null : this.peak - this.now;
    const color = this.now == null ? '#59636f' : colorAt(this.level);
    $('#dial').style.setProperty('--level', this.now == null ? 0 : this.level);
    $('#dial').style.setProperty('--tone', color);
    $('#dial-value').replaceChildren(ltr(this.now == null ? '–' : Math.round(this.now)), h('small', {}, this.unit || ''));
    $('#dial-text').textContent = this.now == null ? 'ממתין לקריאה מהמכשיר' : gap < 1 ? 'זה השיא עד עכשיו' : `${this.unit === 'dBm' ? `\u2066${gap.toFixed(0)} dB\u2069` : `${gap.toFixed(0)} נקודות`} מתחת לשיא`;
    $('#radar-go').textContent = this.radar ? 'עצירה' : this.result ? 'מדידה חוזרת' : 'התחלת סיבוב';
    const seen = Math.round((this.bins.filter((b) => b.n).length / BINS) * 100);
    const r = this.result;
    $('#radar-text').textContent = this.radar
      ? `להסתובב לאט סיבוב שלם. נסרקו ${seen}%.`
      : !r ? 'להצמיד את הטלפון לחזה, מסך כלפי מעלה, ולהסתובב לאט במקום. הגוף חוסם את האות מאחור, וכך מתגלה הכיוון.'
      : !r.ready ? `נסרקו רק ${seen}% מהסיבוב. צריך לפחות 70%.`
      : !r.clear ? 'אין כיוון ברור. כנראה שהאות מגיע בהחזרות מהקירות. כדאי לנסות במקום פתוח יותר.'
      : `האות מגיע מכיוון ${Math.round(r.heading)}° (${compass(r.heading)}). ההפרש בין הכיוונים: \u2066${r.swing.toFixed(0)} dB\u2069.`;
    this.drawRadar();
  }

  drawRadar() {
    const canvas = $('#radar');
    const size = canvas.clientWidth;
    if (!size) return;
    const dpr = Math.min(3, devicePixelRatio || 1);
    if (canvas.width !== Math.round(size * dpr)) canvas.width = canvas.height = Math.round(size * dpr);
    const c = canvas.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, size, size);
    c.translate(size / 2, size / 2);
    const R = size / 2 - 22;
    c.strokeStyle = '#333b45';
    for (const f of [0.33, 0.66, 1]) { c.beginPath(); c.arc(0, 0, R * f, 0, 7); c.stroke(); }
    c.fillStyle = '#a3adb8';
    c.font = '13px Heebo, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    // מיקומים לפי מצפן: צפון למעלה, מזרח מימין
    for (const [t, x, y] of [['צ', 0, -1], ['מז', 1, 0], ['ד', 0, 1], ['מע', -1, 0]]) c.fillText(t, x * (R + 12), y * (R + 12));
    const vals = this.bins.map((b) => (b.n ? b.sum / b.n : null));
    const known = vals.filter((v) => v != null);
    const lo = Math.min(...known), hi = Math.max(...known);
    const at = (deg) => ((deg - 90) * Math.PI) / 180;
    vals.forEach((v, i) => {
      if (v == null) return;
      const f = hi - lo < 1 ? 0.6 : 0.25 + 0.75 * ((v - lo) / (hi - lo));
      c.beginPath();
      c.moveTo(0, 0);
      c.arc(0, 0, R * f, at((i / BINS) * 360 + 0.8), at(((i + 1) / BINS) * 360 - 0.8));
      c.closePath();
      c.fillStyle = colorAt(f);
      c.fill();
    });
    const arrow = (deg, color, width) => {
      const a = at(deg);
      const [x, y] = [Math.cos(a), Math.sin(a)];
      c.strokeStyle = c.fillStyle = color;
      c.lineWidth = width;
      c.lineCap = 'round';
      c.beginPath(); c.moveTo(0, 0); c.lineTo(x * R * 0.9, y * R * 0.9); c.stroke();
      c.beginPath(); c.moveTo(x * R, y * R);
      c.lineTo(x * R * 0.86 - y * R * 0.07, y * R * 0.86 + x * R * 0.07);
      c.lineTo(x * R * 0.86 + y * R * 0.07, y * R * 0.86 - x * R * 0.07);
      c.fill();
    };
    if (this.radar && this.heading != null) arrow(this.heading, '#7cc4ff', 2);
    if (!this.radar && this.result?.clear) { arrow(this.result.heading, '#14171b', 9); arrow(this.result.heading, '#fff', 4); }
  }
}

const compass = (deg) => ['צפון', 'צפון־מזרח', 'מזרח', 'דרום־מזרח', 'דרום', 'דרום־מערב', 'מערב', 'צפון־מערב'][Math.round(deg / 45) % 8];
