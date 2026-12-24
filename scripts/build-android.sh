#!/usr/bin/env bash
# בונה את SignalMapPro.apk (Linux / macOS / Git Bash).
# עם SIGNALMAP_KEYSTORE מוגדר נבנית גרסת release חתומה; אחרת debug, שגם היא ניתנת להתקנה.
set -euo pipefail
cd "$(dirname "$0")/../mobile"
npm ci
npx cap sync android
cd android
if [[ -n "${SIGNALMAP_KEYSTORE:-}" ]]; then type=release; task=assembleRelease; else type=debug; task=assembleDebug; fi
bash ./gradlew --no-daemon testDebugUnitTest "$task"
mkdir -p ../dist
cp "app/build/outputs/apk/$type/SignalMapPro.apk" ../dist/SignalMapPro.apk
echo "mobile/dist/SignalMapPro.apk"
