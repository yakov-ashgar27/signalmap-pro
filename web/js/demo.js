/** מפת הדגמה: ערכים מחושבים, לא מדידה. מסומנת demo ומוצגת ככזו בממשק. */
import { qualityScore } from './score.js';

export function demoMap() {
  const w = 6, h = 5;
  const pts = [[0.5, 0.5], [2, 0.6], [3.7, 0.4], [5.5, 0.6], [0.6, 1.8], [2.3, 1.9], [4, 1.7], [5.4, 2.1], [0.5, 3.2], [2, 3.3], [3.6, 3.1], [5.5, 3.5], [0.7, 4.5], [2.5, 4.4], [4.2, 4.6], [5.4, 4.5]];
  const samples = pts.map(([x, y], i) => {
    const d = Math.hypot(x - 5.3, y - 0.9);
    const wall = x < 2.8 && y > 2.4 ? 11 : 0;
    const wobble = Math.sin(i * 2.7) * 2;
    const dbm = Math.round(-54 - 5.2 * d - wall + wobble);
    const bad = Math.max(0, (-dbm - 66) / 24);
    const ping = Math.round(24 + 190 * bad ** 1.6);
    const jitter = Math.round(3 + 60 * bad ** 1.5);
    const loss = Math.round(22 * bad ** 2);
    return { x, y, dbm, ping, jitter, loss, score: qualityScore({ kind: 'wifi', dbm, ping, jitter, loss }), n: 5, band: '5', id: 'demo', t: i };
  });
  return { id: 'demo', name: 'חדר לדוגמה', w, h, kind: 'wifi', demo: true, samples, created: 0, updated: 0 };
}
