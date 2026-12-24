# בונה את SignalMapPro-Setup.exe ואת הגרסה הניידת. הרצה מתוך תיקיית הפרויקט:
#   powershell -ExecutionPolicy Bypass -File scripts\build-windows.ps1
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..\desktop')

function Run { & $args[0] $args[1..($args.Length - 1)]; if ($LASTEXITCODE) { throw "failed: $args" } }

if (-not (Test-Path .venv)) { Run python -m venv .venv }
$py = '.\.venv\Scripts\python.exe'
Run $py -m pip install --quiet -r requirements-dev.txt
Run $py -m pytest -q

$env:ONEFILE = '1'
Run $py -m PyInstaller --noconfirm --clean SignalMapPro.spec
$env:ONEFILE = '0'
Run $py -m PyInstaller --noconfirm --clean SignalMapPro.spec

$iscc = @("${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe", "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe") |
    Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $iscc) { throw 'Inno Setup 6 is missing. Install: winget install JRSoftware.InnoSetup' }
Run $iscc /Qp installer.iss

Get-ChildItem dist\*.exe | Format-Table Name, @{ n = 'MB'; e = { [math]::Round($_.Length / 1MB, 1) } }
