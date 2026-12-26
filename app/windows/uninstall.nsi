Unicode true
RequestExecutionLevel user
!include "MUI2.nsh"
!include "nsDialogs.nsh"
!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\ChonkyFish"
!define MUI_ICON ".build\pet.ico"
Name "大肥鱼卸载助手"
OutFile "${UNINSTALL_OUT}"
AutoCloseWindow true
Var PreviousDir
Var Owners
Var LockLabel
Var LastBlocked
Var RefreshCount
Page custom WaitForUpdate
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"
VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=2052 "ProductName" "大肥鱼 ChonkyFish"
VIAddVersionKey /LANG=2052 "FileDescription" "大肥鱼卸载助手"
VIAddVersionKey /LANG=2052 "CompanyName" "N5Tar"
VIAddVersionKey /LANG=2052 "LegalCopyright" "Copyright (c) 2026 N5Tar"
VIAddVersionKey /LANG=2052 "FileVersion" "${VERSION}.0"

!include "wait-files.nsh"

Function ValidateInstallation
  ReadRegStr $0 HKCU "${UNKEY}" "InstallLocation"
  ReadRegStr $1 HKCU "${UNKEY}" "UninstallString"
  ${If} $0 == ""
  ${OrIf} $0 != $INSTDIR
  ${OrIf} $1 != '"$INSTDIR\Uninstall.exe"'
  ${OrIfNot} ${FileExists} "$INSTDIR\Uninstall.exe"
  ${OrIfNot} ${FileExists} "$INSTDIR\ChonkyFish.exe"
  ${OrIf} $EXEPATH == "$INSTDIR\Uninstall.exe"
    MessageBox MB_ICONSTOP "未找到有效的大肥鱼安装记录或卸载程序。请在 Windows 设置的「已安装的应用」中核对。" /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

Function .onInit
  IfSilent 0 +2
  Abort
  ReadRegStr $INSTDIR HKCU "${UNKEY}" "InstallLocation"
  Call ValidateInstallation
  StrCpy $PreviousDir $INSTDIR
FunctionEnd

Section
  Call ValidateInstallation
  Call CheckUpdateFiles
  ${If} $3 != 0
    MessageBox MB_ICONSTOP "文件仍被占用或不可写：$5。请关闭相关程序后重试。"
    Abort
  ${EndIf}
  ClearErrors
  Exec '"$INSTDIR\Uninstall.exe"'
  ${If} ${Errors}
    MessageBox MB_ICONSTOP "无法启动 $INSTDIR\Uninstall.exe。请检查文件权限。"
    Abort
  ${EndIf}
SectionEnd
