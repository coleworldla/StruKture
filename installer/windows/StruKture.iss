; StruKture — Windows installer (Inno Setup 6)
;
; Built by scripts/package-windows.ps1:
;   ISCC.exe /DAppVersion=0.3.0 /DSourceDir=<Release folder> /DOutputDir=<dist> installer\windows\StruKture.iss
;
; Per-user install (no admin needed), installs the WebView2 runtime when it is
; missing, and can optionally fetch Python 3.12 so the stem engine can be
; installed from Settings › MODELS.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef SourceDir
  #error SourceDir must point at the built Release folder
#endif
#ifndef OutputDir
  #define OutputDir "..\..\dist\installer"
#endif

#define AppName "StruKture"
#define AppExe "StruKture.exe"
#define OldAppExe "StruKture Redesign.exe"
#define AppPublisher "StruKture"
#define AppURL "https://github.com/coleworldla/StruKture"

[Setup]
AppId={{7C1A9B3E-6C2D-4F3A-9E1B-5B2C7D8E9F10}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#AppPublisher}
AppPublisherURL={#AppURL}
AppSupportURL={#AppURL}/issues
AppUpdatesURL={#AppURL}/releases
DefaultDirName={autopf}\{#AppName}
DefaultGroupName={#AppName}
UninstallDisplayIcon={app}\{#AppExe}
SetupIconFile=strukture.ico
OutputDir={#OutputDir}
OutputBaseFilename=StruKture-Setup-{#AppVersion}
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
DisableProgramGroupPage=yes
; No licence page: StruKture has no agreement of its own for users to accept, and the third-party notices are not one,
; so they are installed beside the app as THIRD_PARTY_NOTICES.txt instead (see [Files]).
LicenseFile=
CloseApplications=yes
RestartApplications=no
MinVersion=10.0

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"
Name: "python"; Description: "Download and install Python 3.12 (needed once for real stem separation, ~25 MB)"; GroupDescription: "Optional components:"; Check: not PythonPresent

[Files]
Source: "{#SourceDir}\{#AppExe}"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#SourceDir}\Helpers\*"; DestDir: "{app}\Helpers"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#SourceDir}\Models\*"; DestDir: "{app}\Models"; Flags: ignoreversion recursesubdirs createallsubdirs skipifsourcedoesntexist
Source: "{#SourceDir}\UI\*"; DestDir: "{app}\UI"; Flags: ignoreversion recursesubdirs createallsubdirs
; the third-party notices (docs/THIRD_PARTY_NOTICES.md, relative to this script) beside the app, as text anyone can open
Source: "..\..\docs\THIRD_PARTY_NOTICES.md"; DestDir: "{app}"; DestName: "THIRD_PARTY_NOTICES.txt"; Flags: ignoreversion
; StruKture's own licence (LICENSE, the GNU AGPL-3.0 text) beside the app
Source: "..\..\LICENSE"; DestDir: "{app}"; DestName: "LICENSE.txt"; Flags: ignoreversion

[InstallDelete]
; the executable was "StruKture Redesign.exe" up to 0.17.44
Type: files; Name: "{app}\{#OldAppExe}"
Type: filesandordirs; Name: "{app}\{#OldAppExe}.WebView2"
; StruKture Link, the Unreal Engine plugin in Helpers\unreal (from 0.41.1): each install brings the whole folder fresh,
; so a newer plugin never keeps a file an older one had
Type: filesandordirs; Name: "{app}\Helpers\unreal\StruKtureLink"
; the UI's scripts, styles and fonts carry a hash in their names: each version brings new names and would leave the
; old ones behind. Only what the app's own build puts there
Type: filesandordirs; Name: "{app}\UI\assets"
Type: filesandordirs; Name: "{app}\UI\remote\assets"

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExe}"
Name: "{group}\Uninstall {#AppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[Run]
Filename: "{tmp}\MicrosoftEdgeWebview2Setup.exe"; Parameters: "/silent /install"; StatusMsg: "Installing the Microsoft Edge WebView2 runtime…"; Check: not WebView2Present; Flags: waituntilterminated
Filename: "{tmp}\python-3.12-amd64.exe"; Parameters: "/quiet InstallAllUsers=0 PrependPath=1 Include_test=0 Include_launcher=1"; StatusMsg: "Installing Python 3.12…"; Tasks: python; Flags: waituntilterminated
Filename: "{app}\{#AppExe}"; Description: "{cm:LaunchProgram,{#AppName}}"; Flags: nowait postinstall skipifsilent
; the network OSC viewer (Settings > OSC & NETWORK) and the UNREAL and BLENDER BRIDGEs (TCP 47930 and 47980 by default, Settings)
; listen on the network: let StruKture through the firewall when installing as admin (one program-wide rule, every profile;
; an upgrade keeps the one that is there)
Filename: "netsh"; Parameters: "advfirewall firewall add rule name=""StruKture"" dir=in action=allow program=""{app}\{#AppExe}"" enable=yes profile=any"; Flags: runhidden; Check: IsAdminInstallMode and FirewallRuleMissing

[UninstallDelete]
Type: filesandordirs; Name: "{app}\{#AppExe}.WebView2"
Type: filesandordirs; Name: "{localappdata}\StruKture\WebView2"

[UninstallRun]
Filename: "netsh"; Parameters: "advfirewall firewall delete rule name=""StruKture"""; Flags: runhidden; RunOnceId: "StruKtureFirewall"; Check: IsAdminInstallMode

[Code]
var
  DownloadPage: TDownloadWizardPage;

function WebView2Present: Boolean;
var
  V: String;
begin
  Result := RegQueryStringValue(HKLM, 'SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', V)
         or RegQueryStringValue(HKCU, 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', V)
         or RegQueryStringValue(HKLM, 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}', 'pv', V);
  if Result then Result := (V <> '') and (V <> '0.0.0.0');
end;

// Whether [Run] still has to add StruKture's firewall rule: netsh adds another one by the same name every time. Windows
// keeps each rule as one registry value, in every language: v2.33|Action=Allow|Active=TRUE|Dir=In|App=<path>|Name=StruKture|
// One the user switched off (Active=FALSE) counts too: it stays off.
function FirewallRuleMissing: Boolean;
var
  Key, App, Rule: String;
  Names: TArrayOfString;
  I: Integer;
begin
  Result := True;
  Key := 'SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\FirewallRules';
  App := Lowercase(ExpandConstant('|App={app}\{#AppExe}|'));
  if RegGetValueNames(HKLM, Key, Names) then
    for I := 0 to GetArrayLength(Names) - 1 do
      if RegQueryStringValue(HKLM, Key, Names[I], Rule) then begin
        Rule := Lowercase(Rule);
        if (Pos(App, Rule) > 0) and (Pos('|name=strukture|', Rule) > 0)
           and (Pos('|action=allow|', Rule) > 0) and (Pos('|dir=in|', Rule) > 0) then
          Result := False;
      end;
end;

function PythonPresent: Boolean;
var
  P: String;
begin
  Result := RegQueryStringValue(HKCU, 'SOFTWARE\Python\PythonCore\3.12\InstallPath', '', P)
         or RegQueryStringValue(HKLM, 'SOFTWARE\Python\PythonCore\3.12\InstallPath', '', P)
         or RegQueryStringValue(HKCU, 'SOFTWARE\Python\PythonCore\3.11\InstallPath', '', P)
         or RegQueryStringValue(HKLM, 'SOFTWARE\Python\PythonCore\3.11\InstallPath', '', P)
         or RegQueryStringValue(HKCU, 'SOFTWARE\Python\PythonCore\3.10\InstallPath', '', P)
         or RegQueryStringValue(HKLM, 'SOFTWARE\Python\PythonCore\3.10\InstallPath', '', P);
end;

function OnDownloadProgress(const Url, FileName: String; const Progress, ProgressMax: Int64): Boolean;
begin
  if Progress = ProgressMax then Log(Format('Downloaded %s', [FileName]));
  Result := True;
end;

procedure InitializeWizard;
begin
  DownloadPage := CreateDownloadPage(SetupMessage(msgWizardPreparing), SetupMessage(msgPreparingDesc), @OnDownloadProgress);
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  NeedDownload: Boolean;
begin
  Result := True;
  if CurPageID = wpReady then begin
    DownloadPage.Clear;
    NeedDownload := False;
    if not WebView2Present then begin
      DownloadPage.Add('https://go.microsoft.com/fwlink/p/?LinkId=2124703', 'MicrosoftEdgeWebview2Setup.exe', '');
      NeedDownload := True;
    end;
    if WizardIsTaskSelected('python') then begin
      DownloadPage.Add('https://www.python.org/ftp/python/3.12.10/python-3.12.10-amd64.exe', 'python-3.12-amd64.exe', '');
      NeedDownload := True;
    end;
    if NeedDownload then begin
      DownloadPage.Show;
      try
        try
          DownloadPage.Download;
        except
          if DownloadPage.AbortedByUser then Log('Download aborted by user')
          else SuppressibleMsgBox(AddPeriod(GetExceptionMessage), mbCriticalError, MB_OK, IDOK);
          Result := False;
        end;
      finally
        DownloadPage.Hide;
      end;
    end;
  end;
end;
