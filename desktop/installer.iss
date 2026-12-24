; Inno Setup 6: ISCC.exe installer.iss  ->  dist\SignalMapPro-Setup.exe
#define AppVersion "1.2.0"

[Setup]
AppId={{6E0B5C4E-3C1B-4E57-9C53-5D0B7E1A9F21}
AppName=SignalMap Pro
AppVersion={#AppVersion}
AppPublisher=SignalMap Pro
DefaultDirName={autopf}\SignalMap Pro
DefaultGroupName=SignalMap Pro
DisableProgramGroupPage=yes
; התקנה למשתמש הנוכחי, ללא הרשאת מנהל
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
OutputDir=dist
OutputBaseFilename=SignalMapPro-Setup
SetupIconFile=icon.ico
UninstallDisplayIcon={app}\SignalMapPro.exe
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes

[Languages]
Name: "hebrew"; MessagesFile: "compiler:Languages\Hebrew.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "dist\SignalMapPro\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{autoprograms}\SignalMap Pro"; Filename: "{app}\SignalMapPro.exe"
Name: "{autodesktop}\SignalMap Pro"; Filename: "{app}\SignalMapPro.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\SignalMapPro.exe"; Description: "{cm:LaunchProgram,SignalMap Pro}"; Flags: nowait postinstall skipifsilent
Filename: "{app}\SignalMapPro.exe"; Flags: nowait; Check: Relaunch

[UninstallRun]
; מחזיר את הגדרת הפרוקסי אם המגן נשאר פעיל
Filename: "{app}\SignalMapPro.exe"; Parameters: "--restore"; RunOnceId: "RestoreProxy"

[Code]
function Relaunch: Boolean;
begin
  Result := WizardSilent and (ExpandConstant('{param:RELAUNCH|0}') = '1');
end;
