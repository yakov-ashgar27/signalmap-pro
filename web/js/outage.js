/** אבחון של "אין אינטרנט": באיזו שכבה התקלה, ומה עושים. כללים טהורים על נתונים שנמדדו. */

/** יש חיבור אם לפחות אחת מהבדיקות האחרונות נענתה. null = עוד לא ידוע. */
export function isOnline(pongs, { transport, validated } = {}) {
  if (transport === 'none') return false;
  const need = validated === true ? 8 : 4; // המערכת טוענת שיש אינטרנט: דורשים יותר ראיות
  const last = pongs.slice(-need);
  if (last.some((p) => p != null)) return true;
  return last.length < need ? null : false;
}

const FIND = { type: 'find', label: 'חיפוש נקודה טובה' };
const settings = (panel, label) => ({ type: 'settings', panel, label });

export function diagnoseOutage({ transport, airplane, sim, dataEnabled, portal, permission, wifi, cell, dbm, kind, gatewayMs, shieldOn }) {
  const dB = (v) => `\u2066${v} dBm\u2069`;
  if (airplane && transport === 'none') return { title: 'מצב טיסה פעיל', why: 'כל עוד הוא דולק אין שום חיבור.', actions: [settings('airplane', 'לכיבוי מצב טיסה')] };

  if (transport === 'wifi' || (transport === 'unknown' && wifi)) {
    if (portal) return { title: 'הרשת דורשת כניסה', why: 'ה-Wi-Fi מחובר, אבל צריך לאשר תנאים או להזין פרטים בדף הכניסה של הרשת.', actions: [settings('wifi', 'להגדרות Wi-Fi')] };
    if (gatewayMs != null) return { title: 'הנתב עובד, האינטרנט שלו לא', why: 'הנתב עונה לטלפון, ולכן הקליטה בבית תקינה והתקלה בינו לבין הספק. מנתקים את הנתב מהחשמל לחצי דקה. אם זה לא עוזר, פונים לספק. בינתיים אפשר לעבור לסלולר.', actions: [settings('wifi', 'למעבר לסלולר')] };
    if (wifi?.dbm != null && wifi.dbm <= -78) return { title: 'ה-Wi-Fi חלש מדי', why: `הטלפון מחובר לרשת, אבל האות (${dB(wifi.dbm)}) לא מספיק להעברת נתונים. מתקרבים לנתב.`, actions: [FIND, settings('wifi', 'להגדרות Wi-Fi')] };
    return { title: 'מחובר ל-Wi-Fi, אבל אין אינטרנט', why: 'מכבים ומדליקים את ה-Wi-Fi. אם זה לא עוזר, מפעילים מחדש את הנתב.', actions: [settings('wifi', 'להגדרות Wi-Fi')] };
  }

  if (permission === false) return { title: 'אין אינטרנט', why: 'כדי לבדוק אם הבעיה היא בקליטה, האפליקציה צריכה הרשאת מיקום.', actions: [{ type: 'permissions', label: 'לאישור' }] };
  if (sim === false) return { title: 'לא זוהה כרטיס SIM', why: 'מוציאים את הכרטיס ומכניסים שוב, או בודקים שה-eSIM פעיל.', actions: [settings('cell', 'להגדרות סלולר')] };
  if (dataEnabled === false) return { title: 'הנתונים הסלולריים כבויים', why: 'יש להפעיל אותם בהגדרות, או להתחבר ל-Wi-Fi.', actions: [settings('cell', 'להפעלה')] };

  if (dbm == null || kind === 'wifi') {
    if (cell?.foreign != null) return { title: 'המפעיל שלך לא נקלט כאן', why: `נקלטת אנטנה של רשת אחרת (${dB(cell.foreign)}), ולכן שיחות חירום אמורות לעבוד. גלישה תתאפשר רק במקום אחר, ב-Wi-Fi או עם SIM של מפעיל שנקלט כאן.`, actions: [FIND, { type: 'wifiScan', label: 'חיפוש Wi-Fi בסביבה' }] };
    return { title: 'אין שום קליטה', why: 'לא נמצאה אנטנה, ותוכנה לא יכולה ליצור אות. מתקרבים לחלון, עולים קומה או יוצאים החוצה. האפליקציה תצפצף כשהחיבור יחזור.', actions: [FIND, { type: 'wifiScan', label: 'חיפוש Wi-Fi בסביבה' }] };
  }
  if (shieldOn) return { title: 'יש קליטה, אבל אין גלישה', why: 'המגן פועל. מכבים אותו קודם, כדי לשלול שהוא הסיבה.', actions: [{ type: 'shieldOff', label: 'לכבות את המגן' }] };
  if (dbm <= -105) return { title: 'האות חלש מדי לגלישה', why: `נקלטת אנטנה (${dB(dbm)}), אבל האות חלש. לפעמים מספיק לזוז מטר או שניים לכיוון חלון.`, actions: [FIND, settings('airplane', 'למצב טיסה וחזרה')] };
  return { title: 'יש קליטה, אבל אין גלישה', why: `האות עצמו סביר (${dB(dbm)}), ולכן שינוי מקום כנראה לא יעזור. מדליקים מצב טיסה לעשר שניות ומכבים. אם זה חוזר, בודקים שהחבילה לא נגמרה, או שיש תקלה אצל המפעיל.`, actions: [settings('airplane', 'למצב טיסה'), FIND] };
}
