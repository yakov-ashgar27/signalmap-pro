# בונה את SignalMapPro.apk ב-Windows.
#   powershell -ExecutionPolicy Bypass -File scripts\build-android.ps1
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..\mobile')

function Run { & $args[0] $args[1..($args.Length - 1)]; if ($LASTEXITCODE) { throw "failed: $args" } }

Run npm.cmd ci
Run npx.cmd cap sync android
Set-Location android
if ($env:SIGNALMAP_KEYSTORE) { $type = 'release'; $task = 'assembleRelease' } else { $type = 'debug'; $task = 'assembleDebug' }
Run .\gradlew.bat --no-daemon testDebugUnitTest $task
New-Item -ItemType Directory -Force ..\dist | Out-Null
Copy-Item "app\build\outputs\apk\$type\SignalMapPro.apk" ..\dist\SignalMapPro.apk -Force
Write-Host 'mobile\dist\SignalMapPro.apk'
