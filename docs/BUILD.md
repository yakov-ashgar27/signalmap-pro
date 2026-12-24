<div dir="rtl">

# בנייה והתקנה

## דרך א: בנייה בענן (ללא התקנת כלים)

1. יוצרים מאגר ב-GitHub ומעלים אליו את תוכן התיקייה, כולל `.github`:

```bash
git init -b main
git add .
git commit -m "SignalMap Pro 1.0.0"
git remote add origin https://github.com/USER/signalmap-pro.git
git push -u origin main
```

2. בלשונית **Actions** הבנייה מתחילה מעצמה.
3. בסיום מורידים מעמוד הריצה, תחת **Artifacts**, את `SignalMapPro-Windows` ואת `SignalMapPro-Android`.
4. לקישור הורדה קבוע ב-Releases:

```bash
git tag v1.0.0
git push origin v1.0.0
```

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

ב-GitHub: ‏Settings > Secrets > Actions, ומוסיפים `KEYSTORE_BASE64` (הפלט של `base64 -w0 signalmap.keystore`) ו-`KEYSTORE_PASSWORD`. אובדן המפתח מונע עדכונים, ולכן כדאי לגבות אותו.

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
