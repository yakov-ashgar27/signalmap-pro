/** מנוע ההמלצות: כללים מפורשים על נתונים שנמדדו. בלי נתון - אין המלצה. */

const overlap24 = (a, b) => Math.max(0, 1 - Math.abs(a - b) / 5);
/** בידוד כיווניות: בלעדיו סימן המינוס של dBm קופץ לצד הלא נכון בתוך משפט עברי. */
const dB = (v, unit = 'dBm') => `\u2066${v} ${unit}\u2069`;
const loudness = (dbm) => Math.min(1, Math.max(0, (dbm + 95) / 55));

/** עומס בכל ערוץ מועמד. ב-2.4GHz ערוצים סמוכים חופפים, ולכן נבחנים רק 1/6/11. */
export function channelLoad(scan, band, ownBssid) {
  const others = scan.filter((n) => n.band === band && n.channel && n.bssid !== ownBssid);
  const base = band === '2.4' ? [1, 6, 11] : [36, 40, 44, 48];
  const list = band === '2.4' ? base : [...new Set([...base, ...others.map((n) => n.channel)])].sort((a, b) => a - b);
  return list.map((channel) => ({
    channel,
    count: others.filter((n) => (band === '2.4' ? overlap24(n.channel, channel) > 0 : n.channel === channel)).length,
    load: others.reduce(
      (s, n) => s + loudness(n.dbm) * (band === '2.4' ? overlap24(n.channel, channel) : n.channel === channel ? 1 : 0),
      0
    ),
  }));
}

export function advise({ caps = {}, live = {}, scan = null, dns = null, mtu = null, shieldOn = false, best = null }) {
  const out = [];
  const add = (level, id, title, why, action) => out.push({ level, id, title, why, action });
  const { kind, dbm, wifi, cell } = live;

  if (live.permission === false) {
    add(3, 'perm', 'לאשר הרשאות מיקום וטלפון', 'אנדרואיד מסתירה את עוצמת האות ואת מזהה התא עד לאישור.', { type: 'permissions', label: 'לאישור' });
  } else if (live.location === false) {
    add(3, 'loc', 'להפעיל את שירותי המיקום', 'כשהמיקום כבוי, המערכת לא מוסרת נתוני תאים ורשתות.', { type: 'settings', panel: 'location', label: 'להגדרות' });
  }

  if (kind === 'wifi' && wifi && dbm != null) {
    const same = (scan || []).filter((n) => n.ssid && n.ssid === wifi.ssid && n.bssid !== wifi.bssid);
    const strongest = (band) => same.filter((n) => n.band === band).sort((a, b) => b.dbm - a.dbm)[0];
    const low = strongest('2.4');
    const high = strongest('5') || strongest('6');
    if (wifi.band !== '2.4' && dbm <= -70) {
      if (low) {
        add(3, 'band24', 'לעבור לתדר 2.4GHz', `האות ב-${wifi.band}GHz חלש (${dB(dbm)}), ובאותה רשת נקלט 2.4GHz בעוצמה ${dB(low.dbm)}. הוא איטי יותר אך עובר קירות טוב יותר.`, { type: 'settings', panel: 'wifi', label: 'להגדרות Wi-Fi' });
      } else {
        add(2, 'band24r', 'להפעיל 2.4GHz בנתב', `האות ב-${wifi.band}GHz חלש (${dB(dbm)}). תדר נמוך יותר נחלש פחות במעבר דרך קירות.`);
      }
    } else if (wifi.band === '2.4' && high && high.dbm >= -65) {
      add(1, 'band5', 'אפשר לעבור ל-5GHz', `5GHz נקלט כאן בעוצמה ${dB(high.dbm)}, מספיק חזק כדי להרוויח מהירות.`, { type: 'settings', panel: 'wifi', label: 'להגדרות Wi-Fi' });
    }
    const roam = same.filter((n) => n.band === wifi.band && n.dbm - dbm >= 10).sort((a, b) => b.dbm - a.dbm)[0];
    if (roam) add(2, 'roam', 'לנתק ולהתחבר מחדש', `המכשיר נשאר על נקודת גישה חלשה. נקודה אחרת באותה רשת חזקה ב-${Math.round(roam.dbm - dbm)} dB.`, { type: 'settings', panel: 'wifi', label: 'להגדרות Wi-Fi' });

    if (scan && wifi.channel && (wifi.band === '2.4' || wifi.band === '5')) {
      const loads = channelLoad(scan, wifi.band, wifi.bssid);
      const own = channelLoad([...scan, { band: wifi.band, channel: wifi.channel, dbm: -200, bssid: '-' }], wifi.band, wifi.bssid);
      const current = own.reduce((a, c) => (Math.abs(c.channel - wifi.channel) < Math.abs(a.channel - wifi.channel) ? c : a));
      const quiet = loads.reduce((a, c) => (c.load < a.load ? c : a));
      if (current.load - quiet.load >= 0.5) {
        add(2, 'channel', `להעביר את הנתב לערוץ ${quiet.channel}`, `ערוץ ${wifi.channel} עמוס ברשתות שכנות; ערוץ ${quiet.channel} הוא הפנוי ביותר מבין הנבדקים. משנים בהגדרות הנתב.`);
      }
    }
  }

  if (cell && kind !== 'wifi') {
    if (cell.sinr != null && cell.sinr < 3 && dbm != null && dbm > -110) {
      add(2, 'sinr', 'להתרחק ממקור הפרעה', `האות עצמו סביר (${dB(dbm)}) אבל יחס אות להפרעה נמוך (${dB(`SINR ${cell.sinr}`, 'dB')}). כמה עשרות סנטימטרים או סיבוב המכשיר עשויים לשנות.`);
    }
    if (dbm != null && dbm <= -112) {
      add(3, 'cellweak', 'להתקרב לחלון או לקיר חיצוני', `העוצמה ${dB(dbm)} קרובה לסף הניתוק. אם יש Wi-Fi, אפשר להפעיל שיחות Wi-Fi.`, { type: 'settings', panel: 'cell', label: 'להגדרות סלולר' });
    }
  }
  if (live.hops >= 3) {
    add(2, 'hops', kind === 'wifi' ? 'החיבור קופץ בין נקודות גישה' : 'המכשיר קופץ בין תאים',
      `זוהו ${live.hops} מעברים בדקות האחרונות. ${kind === 'wifi' ? 'כדאי להישאר בנקודה יציבה או לנעול תדר אחד בנתב.' : 'אם זה קורה בין 5G ל-4G, קיבוע ל-LTE בהגדרות הסלולר מייצב את החיבור.'}`,
      { type: 'settings', panel: kind === 'wifi' ? 'wifi' : 'cell', label: 'להגדרות' });
  }

  if (dns && dns.length) {
    const ok = dns.filter((d) => d.ms != null && d.loss < 50);
    const current = dns.find((d) => d.current);
    const fast = ok.filter((d) => !d.current).sort((a, b) => a.loss - b.loss || a.ms - b.ms)[0];
    if (fast && current && (current.ms == null || current.loss > fast.loss + 20 || current.ms - fast.ms >= 15)) {
      const now = current.ms == null ? 'לא ענה' : `${Math.round(current.ms)}ms`;
      add(2, 'dns', `להחליף DNS ל-${fast.server}`, `${fast.name} ענה בתוך ${Math.round(fast.ms)}ms, ואילו ה-DNS הנוכחי: ${now}. זה מקצר את פתיחת האתרים, לא את מהירות ההורדה.`,
        caps.applyDns ? { type: 'dns', server: fast.server, label: 'להחיל' } : caps.shield === 'vpn' ? { type: 'shield', server: fast.server, label: 'להפעיל דרך המגן' } : null);
    }
  }

  if (mtu && mtu.path) {
    if (mtu.current && mtu.path < mtu.current) {
      add(caps.applyMtu ? 3 : 1, 'mtu', `להוריד MTU ל-${mtu.path}`, `חבילות של ${mtu.current} בתים לא עוברות בנתיב הזה בלי פיצול. התאמה מונעת חבילות שנתקעות.${caps.applyMtu ? '' : ' כאן אפשר לשנות זאת רק בנתב.'}`, caps.applyMtu ? { type: 'mtu', mtu: mtu.path, label: 'להחיל' } : null);
    } else if (live.loss >= 8 && (mtu.current || 0) > 1300 && caps.applyMtu) {
      add(1, 'mtulow', 'לנסות MTU 1280', `אובדן החבילות גבוה (${live.loss}%). חבילה קצרה נפגעת פחות, אך התקורה עולה. שווה ניסיון; השינוי נמחק באתחול.`, { type: 'mtu', mtu: 1280, label: 'לנסות' });
    }
  }

  if (!shieldOn && caps.shield && live.score != null && live.score < 45) {
    add(2, 'shield', 'להפעיל את מגן הקליטה', 'חסימת פרסומות ותעבורת רקע משאירה את רוחב הפס המועט למה שצריך עכשיו.', { type: 'shield', label: 'להפעיל' });
  }
  if (best && live.score != null && best.score - live.score >= 15 && !best.doubt) {
    add(2, 'spot', 'לעבור לנקודה הטובה במפה', `הציון שם ${Math.round(best.score)}, לעומת ${live.score} כאן: ${best.text}.`, { type: 'map', label: 'למפה' });
  }
  return out.sort((a, b) => b.level - a.level);
}
