Unicode true
RequestExecutionLevel user
!include "MUI2.nsh"
!include "x64.nsh"
!include "FileFunc.nsh"
Var Portable
!define PRODUCT "大肥鱼"
!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\ChonkyFish"
!define WEBVIEW "SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"
Name "${PRODUCT}"
OutFile ".build\ChonkyFish-${VERSION}-win-x64-Setup.exe"
InstallDir "$LOCALAPPDATA\Programs\ChonkyFish"
!define MUI_ICON ".build\pet.ico"
!define MUI_UNICON ".build\pet.ico"
SetCompressor zlib
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "请使用 Windows x64。"
    Abort
  ${EndIf}
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/PORTABLE" $1
  ${IfNot} ${Errors}
    StrCpy $Portable "yes"
  ${EndIf}
FunctionEnd

Section "大肥鱼"
  ; An extracted copy never installs prerequisites or changes the user's shortcuts or registry.
  ${If} $Portable == "yes"
    Goto extract
  ${EndIf}
  SetRegView 32
  ReadRegStr $0 HKLM "${WEBVIEW}" "pv"
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    ReadRegStr $0 HKCU "${WEBVIEW}" "pv"
  ${EndIf}
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    InitPluginsDir
    File /oname=$PLUGINSDIR\WebView2Setup.exe "${BOOTSTRAP}"
    ExecWait '"$PLUGINSDIR\WebView2Setup.exe" /silent /install' $1
    ${If} $1 != 0
      MessageBox MB_ICONSTOP "WebView2 安装失败。请检查网络或先安装 Microsoft Edge WebView2 Runtime。"
      Abort
    ${EndIf}
  ${EndIf}
  extract:
  SetOutPath "$INSTDIR"
  File /r ".build\win-x64\*"
  ${If} $Portable == "yes"
    Return
  ${EndIf}
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\大肥鱼.lnk" "$INSTDIR\ChonkyFish.exe" "" "$INSTDIR\ChonkyFish.ico"
  ${IfNot} ${FileExists} "$DESKTOP\${PRODUCT}.lnk"
    ClearErrors
    CreateShortcut "$DESKTOP\${PRODUCT}.lnk" "$INSTDIR\ChonkyFish.exe" "" "$INSTDIR\ChonkyFish.ico"
    ${IfNot} ${Errors}
      WriteRegStr HKCU "${UNKEY}" "DesktopShortcut" "$DESKTOP\${PRODUCT}.lnk"
    ${EndIf}
  ${EndIf}
  WriteRegStr HKCU "${UNKEY}" "DisplayName" "${PRODUCT}"
  WriteRegStr HKCU "${UNKEY}" "DisplayIcon" "$INSTDIR\ChonkyFish.exe"
  WriteRegStr HKCU "${UNKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
SectionEnd

Section "Uninstall"
  !include ".build\remove-files.nsh"
  Delete "$SMPROGRAMS\大肥鱼.lnk"
  ReadRegStr $0 HKCU "${UNKEY}" "DesktopShortcut"
  ${If} $0 == "$DESKTOP\${PRODUCT}.lnk"
    Delete "$DESKTOP\${PRODUCT}.lnk"
  ${EndIf}
  DeleteRegKey HKCU "${UNKEY}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
