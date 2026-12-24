<div dir="rtl">

# בנייה והתקנה

## דרך א: בנייה בענן (ללא התקנת כלים)

כל דחיפה ל-`main` בונה את שתי הגרסאות ב-Actions, והקבצים מופיעים תחת **Artifacts**.

### פרסום גרסה שמתעדכנת לבד

חד־פעמי: מוסיפים ב-Settings > Secrets and variables > Actions סוד בשם `KEYSTORE_BASE64`, שמכיל את מפתח החתימה.

בכל גרסה:

```bash
node scripts/set-version.mjs 1.3.0
git commit -am "1.3.0" && git push
```

כשהבנייה מצליחה, הגרסה מתפרסמת ב-Releases עם `update.json`, והאפליקציות מוצאות אותה.

- **אנדרואיד:** בדיקה בפתיחה ובכל 6 שעות. ב-Android 12 ומעלה ההתקנה שקטה, כדקה אחרי שיוצאים מהאפליקציה; בגרסאות קודמות יש אישור של המערכת. בפעם הראשונה מאשרים "התקנת אפליקציות לא מוכרות". כשהמגן פועל ההתקנה ממתינה.
- **Windows:** ההתקנה מתבצעת כשסוגרים את התוכנה. גרסה ניידת רק מודיעה.
- **אימות:** ‏HTTPS ו-SHA-256, ובאנדרואיד גם החתימה. עדכון עובד רק כל עוד המאגר ציבורי.

## דרך ב: `SignalMapPro-Setup.exe` במחשב Windows

דרוש Windows 10/11 ‏64-bit.

```powershell
winget install Python.Python.3.12
winget install JRSoftware.InnoSetup
```

פותחים חלון PowerShell חדש בתיקיית הפרויקט:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build-windows.ps1
```

התוצאה ב-`desktop\dist`:

- `SignalMapPro-Setup.exe`: התקנה רגילה, למשתמש הנוכחי.
- `SignalMapPro-Portable.exe`: קובץ יחיד ללא התקנה.

הרצה מהקוד, בלי אריזה:

```powershell
cd desktop
python -m pip install -r requirements.txt
python run.py
```

**בהפעלה הראשונה**

- הקובץ אינו חתום בתעודה מסחרית, ולכן SmartScreen עשוי להזהיר: More info, ואז Run anyway.
- ב-Windows 11 נתוני Wi-Fi דורשים גישה למיקום: הגדרות > פרטיות ואבטחה > מיקום > "אפשר לאפליקציות שולחן עבודה לגשת למיקום".

## דרך ג: `SignalMapPro.apk`

דרושים Node.js 22 ומעלה, JDK 21 ו-Android Studio (או Android SDK עם Platform 36). מגדירים את מיקום ה-SDK:

```powershell
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
powershell -ExecutionPolicy Bypass -File scripts\build-android.ps1
```

ב-Linux או macOS:

```bash
export ANDROID_HOME="$HOME/Android/Sdk"
bash scripts/build-android.sh
```

התוצאה: `mobile/dist/SignalMapPro.apk`. להתקנה בכבל:

```bash
adb install -r mobile/dist/SignalMapPro.apk
```

או מעבירים את הקובץ לטלפון, פותחים אותו ומאשרים התקנה ממקור לא מוכר. לאחר מכן מאשרים מיקום מדויק וטלפון, ומשאירים את שירותי המיקום פעילים.

### חתימה קבועה (מומלץ לפני הפצה)

גרסת debug נחתמת במפתח של המחשב שבנה אותה. גרסה שנבנתה במקום אחר לא תותקן מעליה בלי הסרה, וההסרה מוחקת מפות. מפתח קבוע פותר זאת:

```bash
keytool -genkeypair -v -keystore signalmap.keystore -alias signalmap -keyalg RSA -keysize 4096 -validity 10000
export SIGNALMAP_KEYSTORE="$PWD/signalmap.keystore"
read -rs SIGNALMAP_KEYSTORE_PASSWORD && export SIGNALMAP_KEYSTORE_PASSWORD
bash scripts/build-android.sh
```

בבנייה בענן הסיסמה היא `signalmap`, וההגנה היא סודיות הקובץ עצמו. אובדן המפתח מונע עדכונים, ולכן צריך לגבות אותו. מי שמחזיק בו יכול לחתום על עדכון, ולכן אין להעלות אותו למאגר.

## PWA

מפעילים את `pwa` בלשונית Actions, אחרי בחירת GitHub Actions תחת Settings > Pages. פותחים את הכתובת בטלפון ובוחרים "הוספה למסך הבית". ב-PWA אין dBm.

## בדיקות

```bash
npm test
cd desktop && python -m pip install -r requirements-dev.txt && python -m pytest
cd mobile/android && ./gradlew testDebugUnitTest
```

## מה המגן עושה

- **אנדרואיד:** VPN מקומי שמנותבות אליו שאילתות DNS בלבד. אפליקציה שמשתמשת ב-DNS מוצפן משלה, או הגדרת "DNS פרטי" עם שם שרת, עוקפות אותו. אנדרואיד מאפשרת VPN אחד בכל רגע.
- **Windows:** פרוקסי מקומי. הוא חל על דפדפנים ותוכנות שמכבדים את הגדרת הפרוקסי, לא על שירותי מערכת; לאלה מיועד המתג "רשת מדודה". ‏HTTPS אינו מפוענח, ולכן ניסיון חוזר מתבצע רק בפתיחת חיבור.
- אם התוכנה נסגרה בפתאומיות כשהמגן פעיל, הפעלה מחדש מחזירה את הגדרת הפרוקסי. אפשר גם `SignalMapPro.exe --restore`.

</div>
